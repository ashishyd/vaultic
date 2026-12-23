const statusEl = document.getElementById('status')
const listEl = document.getElementById('list')
const pageEl = document.getElementById('page')
const saveBookmarkBtn = document.getElementById('saveBookmark')
const saveBookmarkLabel = document.getElementById('saveBookmarkLabel')
const queueEl = document.getElementById('queue')
const queueText = document.getElementById('queueText')
const queueSyncBtn = document.getElementById('queueSync')
const queueDiscardBtn = document.getElementById('queueDiscard')

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  return tab
}

function setStatus(text, kind) {
  statusEl.textContent = text
  statusEl.className = `status ${kind || ''}`
}

async function load() {
  listEl.innerHTML = ''
  saveBookmarkBtn.hidden = true
  await showQueue()
  const tab = await activeTab()
  if (!tab?.url || !/^https?:/.test(tab.url)) {
    pageEl.textContent = 'Open a website to see matching logins.'
    setStatus('Idle', '')
    return
  }
  pageEl.textContent = new URL(tab.url).hostname

  const status = await chrome.runtime.sendMessage({ type: 'status' })
  if (!status?.ok && status?.error === 'bridge_unreachable') {
    setStatus('Vaultic not running', 'err')
    setUpSaveBookmark(tab)
    listEl.innerHTML = `<div class="empty">Start the Vaultic desktop app, then click Refresh. If this is the first time, open Options and paste your bridge token (or install the native host from Vaultic → Settings).</div>`
    return
  }
  if (status?.error === 'no_token' || status?.error === 'unauthorized' || status?.status === 401) {
    setStatus('Needs setup', 'warn')
    listEl.innerHTML = `<div class="empty">Open Options and paste the bridge token from Vaultic → Settings → Browser extension. Or click “Install browser bridge” in Vaultic Settings.</div>`
    return
  }
  if (!status?.unlocked) {
    setStatus('Locked', 'warn')
    setUpSaveBookmark(tab)
    listEl.innerHTML = `<div class="empty">Unlock Vaultic on your Mac to fill logins.</div>`
    return
  }
  setStatus('Unlocked', 'ok')
  setUpSaveBookmark(tab)

  const result = await chrome.runtime.sendMessage({ type: 'findLogins', url: tab.url })
  const logins = result?.logins || []
  if (!logins.length) {
    listEl.innerHTML = `<div class="empty">No saved logins match this site. Log in once and Vaultic will offer to save.</div>`
    return
  }

  for (const login of logins) {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'login'
    btn.innerHTML = `<strong>${escapeHtml(login.service)}</strong><span>${escapeHtml(login.username || '(no username)')}${login.hasTotp ? ' · TOTP' : ''}</span>`
    btn.addEventListener('click', async () => {
      btn.disabled = true
      setStatus('Authenticating…', 'warn')
      // The service worker unlocks and fills: this popup closes if Vaultic takes focus to ask for a password.
      const result = await chrome.runtime.sendMessage({
        type: 'fillLogin',
        id: login.id,
        tabId: tab.id,
        pageUrl: tab.url,
        loginUrl: login.url
      })
      if (!result?.ok) {
        btn.disabled = false
        const text = { auth_declined: 'Auth cancelled', no_password: 'Login has no password saved' }
        setStatus(text[result?.error] || 'Fill failed', 'err')
        return
      }
      window.close()
    })
    listEl.appendChild(btn)
  }
}

function setUpSaveBookmark(tab) {
  saveBookmarkBtn.hidden = false
  saveBookmarkBtn.disabled = false
  saveBookmarkLabel.textContent = 'Save this page to Vaultic'
  saveBookmarkBtn.onclick = async () => {
    saveBookmarkBtn.disabled = true
    saveBookmarkLabel.textContent = 'Saving…'
    const result = await chrome.runtime.sendMessage({ type: 'saveBookmarkFromTab', tabId: tab.id })
    if (result?.queued) {
      saveBookmarkLabel.textContent = 'Saved in Chrome ✓'
      await showQueue()
    } else if (result?.ok && result?.alreadyExists) {
      saveBookmarkLabel.textContent = 'Already saved'
    } else if (result?.ok) {
      saveBookmarkLabel.textContent = 'Saved to Vaultic ✓'
    } else if (result?.error === 'auth_declined') {
      saveBookmarkLabel.textContent = 'Touch ID cancelled — try again'
      saveBookmarkBtn.disabled = false
    } else {
      saveBookmarkLabel.textContent = result?.message || 'Could not save — try again'
      saveBookmarkBtn.disabled = false
    }
  }
}

async function showQueue(note) {
  const { waiting = 0, unreadable = 0 } = (await chrome.runtime.sendMessage({ type: 'queueStatus' })) || {}
  const lines = []
  if (waiting) lines.push(`${waiting} save${waiting === 1 ? '' : 's'} waiting in Chrome.`)
  if (unreadable) lines.push(`${unreadable} can't be read by this vault.`)
  if (note) lines.push(note)
  queueEl.hidden = waiting + unreadable === 0
  queueText.textContent = lines.join(' ')
  queueSyncBtn.disabled = false
  queueSyncBtn.textContent = 'Sync'
  queueDiscardBtn.textContent = 'Discard all'
  queueDiscardBtn.classList.remove('danger')
}

queueSyncBtn.addEventListener('click', async () => {
  queueSyncBtn.disabled = true
  queueSyncBtn.textContent = 'Syncing…'
  const result = await chrome.runtime.sendMessage({ type: 'syncQueue' })
  const notes = {
    auth_declined: 'Touch ID cancelled.',
    locked: 'Unlock Vaultic first.',
    bridge_unreachable: 'Open Vaultic first.',
    busy: 'Vaultic is already asking. Check its window.'
  }
  await showQueue(result?.ok ? '' : notes[result?.error] || 'Could not sync. Try again.')
})

queueDiscardBtn.addEventListener('click', async () => {
  // Second click confirms: discarded saves cannot be brought back.
  if (!queueDiscardBtn.classList.contains('danger')) {
    queueDiscardBtn.classList.add('danger')
    queueDiscardBtn.textContent = 'Delete for good?'
    return
  }
  await chrome.runtime.sendMessage({ type: 'discardQueue' })
  await showQueue()
})

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

document.getElementById('refresh').addEventListener('click', () => load())
document.getElementById('options').addEventListener('click', () => chrome.runtime.openOptionsPage())
load()
