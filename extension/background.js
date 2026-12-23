import { vaultRequest, setStoredToken } from './bridge.js'
import { saveOrQueue, noteQueueKey, syncQueue, queueStatus, discardQueue, updateAlarm } from './queue.js'

chrome.alarms.onAlarm.addListener(() => {
  syncQueue().catch(() => {})
})
// Chrome may drop alarms when it restarts, so check each time this worker loads.
updateAlarm().catch(() => {})

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  handle(message).then(sendResponse)
  return true // async
})

async function handle(message) {
  switch (message?.type) {
    case 'status':
      return vaultRequest('status')
    case 'findLogins':
      return findLogins(message.url)
    case 'unlockLogin':
      return vaultRequest('unlockLogin', { id: message.id })
    case 'saveLogin':
      return saveOrQueue('saveLogin', message)
    case 'queueStatus':
      return queueStatus()
    case 'syncQueue':
      return syncQueue(true)
    case 'discardQueue':
      return discardQueue()
    case 'saveBookmarkFromTab':
      return saveBookmarkFromTab(message.tabId)
    case 'setToken':
      await setStoredToken(message.token)
      return { ok: true }
    case 'getToken': {
      const { bridgeToken } = await chrome.storage.local.get('bridgeToken')
      return { ok: true, token: bridgeToken || '' }
    }
    case 'fillLogin':
      return fillLogin(message)
    default:
      return { ok: false, error: 'unknown' }
  }
}

async function findLogins(url) {
  const result = await vaultRequest('findLogins', { url })
  noteQueueKey(result).catch(() => {})
  return result
}

async function fillLogin({ id, tabId, pageUrl, loginUrl }) {
  const unlocked = await vaultRequest('unlockLogin', { id })
  if (!unlocked?.ok) return { ok: false, error: unlocked?.error || 'unlock_failed' }
  if (!unlocked.password) return { ok: false, error: 'no_password' }
  // Not awaited: the popup closes first, so pages that hide password fields under it restore them.
  fillTabWithRetry({
    tabId,
    pageUrl,
    loginUrl,
    username: unlocked.username || '',
    password: unlocked.password,
    totp: unlocked.totp || ''
  }).catch(() => {})
  return { ok: true }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

/** Injected into the page — must stay self-contained (no outer scope). Reads what's
 * already rendered in the tab, so it works on JS-rendered and login-walled pages too. */
function pageExtractPreview() {
  function meta(selector) {
    const el = document.querySelector(selector)
    return el ? el.getAttribute('content') || undefined : undefined
  }
  const title =
    meta('meta[property="og:title"]') || document.title || undefined
  const description =
    meta('meta[property="og:description"]') || meta('meta[name="description"]') || undefined
  const rawImage = meta('meta[property="og:image"]') || meta('meta[name="twitter:image"]') || undefined
  let image
  if (rawImage) {
    try {
      image = new URL(rawImage, document.baseURI).toString()
    } catch {
      image = undefined
    }
  }
  return { url: location.href, title, description, image }
}

async function saveBookmarkFromTab(tabId) {
  if (!tabId) return { ok: false, error: 'no_tab' }
  let page
  try {
    const results = await chrome.scripting.executeScript({ target: { tabId }, func: pageExtractPreview })
    page = results?.[0]?.result
  } catch {
    return { ok: false, error: 'page_unavailable' }
  }
  if (!page?.url || !/^https?:/.test(page.url)) {
    return { ok: false, error: 'unsupported_page' }
  }
  return saveOrQueue('saveBookmark', {
    title: page.title || page.url,
    url: page.url,
    description: page.description,
    imageUrl: page.image
  })
}

/** Injected into the page — must stay self-contained (no outer scope). */
function pageFillCredentials(username, password, hosts, secureOnly) {
  // Checked here, inside the frame, so a tab that navigated or a third-party iframe never receives the password.
  const frameHost = location.hostname.replace(/^www\./, '').toLowerCase()
  const allowed = hosts.some((h) => frameHost === h || frameHost.endsWith('.' + h))
  if (!allowed || (secureOnly && location.protocol !== 'https:')) return { ok: false, error: 'wrong_origin' }

  function isCandidate(el) {
    if (!el || el.disabled) return false
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    return true
  }

  function collectInputs(root, out = []) {
    if (!root) return out
    const nodes = root.querySelectorAll ? root.querySelectorAll('input') : []
    for (const el of nodes) {
      out.push(el)
      if (el.shadowRoot) collectInputs(el.shadowRoot, out)
    }
    const all = root.querySelectorAll ? root.querySelectorAll('*') : []
    for (const el of all) {
      if (el.shadowRoot) collectInputs(el.shadowRoot, out)
    }
    return out
  }

  function setNativeValue(input, value) {
    input.focus()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    if (setter) setter.call(input, value)
    else input.value = value
    input.dispatchEvent(new Event('focusin', { bubbles: true }))
    input.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertReplacementText',
        data: value
      })
    )
    input.dispatchEvent(new Event('change', { bubbles: true }))
    input.dispatchEvent(new Event('blur', { bubbles: true }))
    input.focus()
  }

  const inputs = collectInputs(document)
  const passwords = inputs.filter(
    (el) =>
      (el.type === 'password' ||
        el.autocomplete === 'current-password' ||
        el.autocomplete === 'new-password') &&
      isCandidate(el)
  )
  if (!passwords.length) return { ok: false, error: 'no_password_field', scanned: inputs.length }

  const pw = passwords[0]
  const scope =
    pw.closest('form') ||
    pw.closest('[class*="login" i], [class*="auth" i], main') ||
    document
  const userCandidates = [...scope.querySelectorAll('input')].filter(
    (el) =>
      el !== pw &&
      el.type !== 'password' &&
      el.type !== 'hidden' &&
      el.type !== 'submit' &&
      el.type !== 'button' &&
      isCandidate(el) &&
      (el.type === 'text' ||
        el.type === 'email' ||
        el.type === 'tel' ||
        /user|email|login|id/i.test(el.name || '') ||
        /user|email|login|id/i.test(el.id || '') ||
        el.autocomplete === 'username' ||
        el.autocomplete === 'email')
  )
  const userField =
    userCandidates.filter((el) => pw.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING).at(-1) ||
    userCandidates[0] ||
    null

  if (userField && username) setNativeValue(userField, username)
  if (password) setNativeValue(pw, password)
  // Same isolated world as content.js, so it can skip the "save?" bar for a password we filled.
  globalThis.__vaulticFilled = password
  return { ok: true }
}

function hostOf(url) {
  try {
    return new URL(url.includes('://') ? url : `https://${url}`).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return ''
  }
}

async function tryFill(tabId, username, password, totp, pageUrl, loginUrl) {
  const hosts = [pageUrl, loginUrl].map((u) => hostOf(u || '')).filter(Boolean)
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: pageFillCredentials,
    args: [username, password, hosts, pageUrl.startsWith('https:')]
  })
  const hit = results?.find((r) => r.result?.ok)
  if (!hit) {
    return results?.find((r) => r.result?.error)?.result || { ok: false, error: 'no_password_field' }
  }
  await chrome.scripting
    .executeScript({
      target: { tabId, frameIds: [hit.frameId] },
      func: (withTotp) => {
        let toast = document.querySelector('.vaultic-toast')
        if (!toast) {
          toast = document.createElement('div')
          toast.className = 'vaultic-toast'
          document.body.appendChild(toast)
        }
        toast.textContent = withTotp ? 'Filled — TOTP copied' : 'Filled from Vaultic'
        toast.classList.add('vaultic-toast-show')
        clearTimeout(toast._t)
        toast._t = setTimeout(() => toast.classList.remove('vaultic-toast-show'), 2800)
      },
      args: [Boolean(totp)]
    })
    .catch(() => {})
  return hit.result
}

async function fillTabWithRetry({ tabId, username, password, totp, pageUrl, loginUrl }) {
  // Wait for popup to close so blur-sensitive login pages restore inputs.
  await sleep(120)
  for (let i = 0; i < 10; i++) {
    try {
      const result = await tryFill(tabId, username, password, totp || '', pageUrl, loginUrl)
      if (result?.ok) return result
    } catch {
      /* tab may be briefly unavailable */
    }
    await sleep(100 + i * 50)
  }
  await chrome.scripting
    .executeScript({
      target: { tabId },
      func: () => {
        let toast = document.querySelector('.vaultic-toast')
        if (!toast) {
          toast = document.createElement('div')
          toast.className = 'vaultic-toast'
          document.body.appendChild(toast)
        }
        toast.textContent = 'Could not find a password field — click the page and try again'
        toast.classList.add('vaultic-toast-show')
        clearTimeout(toast._t)
        toast._t = setTimeout(() => toast.classList.remove('vaultic-toast-show'), 4000)
      }
    })
    .catch(() => {})
  return { ok: false, error: 'no_password_field' }
}

// Right-click menu: save a link (or the current video/page) without opening the popup.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'vaultic-save-link', title: 'Save link to Vaultic', contexts: ['link'] })
  chrome.contextMenus.create({ id: 'vaultic-save-video', title: 'Save this page to Vaultic', contexts: ['video'] })
  chrome.contextMenus.create({ id: 'vaultic-save-page', title: 'Save page to Vaultic', contexts: ['page'] })
})

chrome.contextMenus.onClicked.addListener((info, tab) => {
  // A video's own src is usually a signed/blob URL that won't resolve later, so for
  // video/page clicks we bookmark the tab itself (e.g. the tweet), not the media file.
  const url = info.menuItemId === 'vaultic-save-link' ? info.linkUrl : tab?.url
  saveBookmarkUrl(url, tab?.title).catch(() => {})
})

async function saveBookmarkUrl(url, title) {
  if (!url || !/^https?:/.test(url)) return
  const result = await saveOrQueue('saveBookmark', { title: title || url, url })
  const message = result?.ok
    ? result.queued
      ? result.message
      : result.alreadyExists
        ? 'Already saved to Vaultic'
        : 'Saved to Vaultic'
    : result?.error === 'auth_declined'
      ? 'Touch ID cancelled — not saved'
      : result?.message || 'Could not save — open Vaultic and try again'
  chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: 'Vaultic',
    message
  })
}

// Toolbar badge: show match count for active tab when possible
chrome.tabs.onActivated.addListener(async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (tab?.url?.startsWith('http')) await refreshBadge(tab)
  } catch {
    /* ignore */
  }
})

chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (info.status === 'complete' && tab.active && tab.url?.startsWith('http')) {
    await refreshBadge(tab)
  }
})

async function refreshBadge(tab) {
  const result = await findLogins(tab.url)
  if (result.ok && Array.isArray(result.logins) && result.logins.length > 0) {
    chrome.action.setBadgeText({ text: String(result.logins.length), tabId: tab.id })
    chrome.action.setBadgeBackgroundColor({ color: '#2DD4BF', tabId: tab.id })
  } else {
    chrome.action.setBadgeText({ text: '', tabId: tab.id })
  }
}
