/**
 * Detects login forms, offers fill from Vaultic, and offers to save submitted credentials.
 * Fill logic is SPA-safe (Angular / React).
 *
 * Guarded so a second inject (extension reload / executeScript) does not throw
 * "Identifier has already been declared".
 */
;(() => {
  if (globalThis.__vaulticContentLoaded) return
  globalThis.__vaulticContentLoaded = true

  // Lives in a closed shadow root so page scripts can't read the usernames in it.
  const POPUP_CSS = `
button { font: inherit; }
.vaultic-popup {
  position: absolute;
  z-index: 2147483647;
  min-width: 240px;
  max-width: 320px;
  max-height: 280px;
  overflow: auto;
  border-radius: 12px;
  border: 1px solid #243044;
  background: #0B1220;
  color: #E7ECF7;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
  font: 13px/1.4 ui-sans-serif, system-ui, -apple-system, sans-serif;
  padding: 6px;
}

.vaultic-brand {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #2DD4BF;
  padding: 6px 10px 4px;
}

.vaultic-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  text-align: left;
  border: none;
  background: transparent;
  color: inherit;
  border-radius: 8px;
  padding: 8px 10px;
  cursor: pointer;
}

.vaultic-item:hover {
  background: #16213A;
}

.vaultic-item-title {
  font-weight: 600;
}

.vaultic-item-sub {
  font-size: 11px;
  color: #8B99B8;
}

.vaultic-popup-empty {
  padding: 12px 10px;
  font-size: 12px;
  color: #E7ECF7;
}

.vaultic-muted {
  margin-top: 4px;
  color: #8B99B8;
  font-size: 11px;
}
`

  const STATE = {
    popup: null,
    lastCreds: null
  }

  function isVisible(el) {
    if (!el || el.disabled) return false
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    return true
  }

  function collectInputs(root, out = []) {
    if (!root?.querySelectorAll) return out
    for (const el of root.querySelectorAll('input')) out.push(el)
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) collectInputs(el.shadowRoot, out)
    }
    return out
  }

  function findPasswordFields(root = document) {
    return collectInputs(root).filter(
      (el) =>
        (el.type === 'password' ||
          el.autocomplete === 'current-password' ||
          el.autocomplete === 'new-password') &&
        isVisible(el)
    )
  }

  function findUsernameField(formOrDoc, passwordField) {
    const scope =
      passwordField.closest('form') ||
      passwordField.closest('[class*="login" i], [class*="auth" i], main') ||
      formOrDoc ||
      document
    const candidates = [
      ...scope.querySelectorAll(
        [
          'input[type="email"]',
          'input[type="text"]',
          'input[type="tel"]',
          'input[name*="user" i]',
          'input[name*="email" i]',
          'input[name*="login" i]',
          'input[id*="user" i]',
          'input[id*="email" i]',
          'input[autocomplete="username"]',
          'input[autocomplete="email"]'
        ].join(', ')
      )
    ].filter((el) => el !== passwordField && el.type !== 'password' && isVisible(el))

    const before = candidates.filter((el) => {
      return passwordField.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING
    })
    return before[before.length - 1] || candidates[0] || null
  }

  function setNativeValue(input, value) {
    input.focus()
    const proto = HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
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
    input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Unidentified' }))
    input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Unidentified' }))
  }

  function fillCredentials(username, password) {
    const passwords = findPasswordFields()
    if (!passwords.length) return { ok: false, error: 'no_password_field' }
    const pw = passwords[0]
    const userField = findUsernameField(document, pw)
    if (userField && username) setNativeValue(userField, username)
    if (password) setNativeValue(pw, password)
    globalThis.__vaulticFilled = password
    pw.focus()
    pw.dispatchEvent(new Event('input', { bubbles: true }))
    return { ok: true }
  }

  globalThis.__vaulticFill = fillCredentials

  function removePopup() {
    STATE.popup?.remove()
    STATE.popup = null
  }

  function showPopup(anchor, logins, onPick) {
    removePopup()
    const rect = anchor.getBoundingClientRect()
    const el = document.createElement('div')
    el.className = 'vaultic-popup'
    el.style.top = `${window.scrollY + rect.bottom + 6}px`
    el.style.left = `${window.scrollX + rect.left}px`

    if (!logins.length) {
      el.innerHTML =
        '<div class="vaultic-popup-empty">No Vaultic logins for this site.<div class="vaultic-muted">Unlock Vaultic or save a login first.</div></div>'
    } else {
      el.innerHTML = logins
        .map(
          (l, i) =>
            `<button type="button" class="vaultic-item" data-i="${i}">
            <span class="vaultic-item-title">${escapeHtml(l.service)}</span>
            <span class="vaultic-item-sub">${escapeHtml(l.username || '(no username)')}</span>
          </button>`
        )
        .join('')
    }

    const brand = document.createElement('div')
    brand.className = 'vaultic-brand'
    brand.textContent = 'Vaultic'
    el.prepend(brand)

    el.addEventListener('click', (e) => {
      if (!e.isTrusted) return
      const btn = e.target.closest('.vaultic-item')
      if (!btn) return
      const login = logins[Number(btn.dataset.i)]
      if (login) onPick(login)
    })

    const host = document.createElement('div')
    host.style.cssText = 'all: initial; position: absolute; top: 0; left: 0; z-index: 2147483647'
    const style = document.createElement('style')
    style.textContent = POPUP_CSS
    host.attachShadow({ mode: 'closed' }).append(style, el)
    document.body.appendChild(host)
    STATE.popup = host

    const dismiss = (ev) => {
      // Events from a closed shadow root are retargeted to its host.
      if (ev.target === host || ev.target === anchor) return
      removePopup()
      document.removeEventListener('mousedown', dismiss, true)
    }
    setTimeout(() => document.addEventListener('mousedown', dismiss, true), 0)
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  }

  async function unlockAndFill(loginId) {
    const unlocked = await chrome.runtime.sendMessage({ type: 'unlockLogin', id: loginId })
    if (!unlocked?.ok) {
      showToast(unlocked?.error === 'auth_declined' ? 'Touch ID cancelled' : 'Could not unlock login')
      return false
    }
    const result = fillCredentials(unlocked.username || '', unlocked.password || '')
    if (!result.ok) {
      showToast('No password field found on this page')
      return false
    }
    if (unlocked.totp) {
      // Vaultic put the code on the clipboard and clears it after 30 s.
      showToast('Filled — TOTP copied to clipboard')
    } else {
      showToast('Filled from Vaultic')
    }
    return true
  }

  function ensureFillButton(passwordField) {
    if (passwordField.dataset.vaulticWired) return
    passwordField.dataset.vaulticWired = '1'

    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'vaultic-fill-btn'
    btn.title = 'Fill with Vaultic'
    btn.textContent = 'V'

    function place() {
      const rect = passwordField.getBoundingClientRect()
      btn.style.position = 'fixed'
      btn.style.top = `${Math.max(4, rect.top + (rect.height - 22) / 2)}px`
      btn.style.left = `${Math.min(window.innerWidth - 30, rect.right - 28)}px`
      btn.style.display = isVisible(passwordField) ? 'block' : 'none'
    }

    btn.addEventListener('mousedown', (e) => {
      e.preventDefault()
      e.stopPropagation()
    })
    btn.addEventListener('click', async (e) => {
      // A page script can click this button; only a real click may list logins.
      if (!e.isTrusted) return
      e.preventDefault()
      e.stopPropagation()
      const result = await chrome.runtime.sendMessage({ type: 'findLogins', url: location.href })
      if (result?.error === 'locked' || result?.status === 423) {
        showToast('Unlock Vaultic to fill logins')
        return
      }
      const logins = result?.logins || []
      showPopup(passwordField, logins, async (login) => {
        removePopup()
        await unlockAndFill(login.id)
      })
    })

    document.documentElement.appendChild(btn)
    place()
    passwordField.addEventListener('focus', place)
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
  }

  function showToast(message) {
    let toast = document.querySelector('.vaultic-toast')
    if (!toast) {
      toast = document.createElement('div')
      toast.className = 'vaultic-toast'
      document.body.appendChild(toast)
    }
    toast.textContent = message
    toast.classList.add('vaultic-toast-show')
    clearTimeout(toast._t)
    toast._t = setTimeout(() => toast.classList.remove('vaultic-toast-show'), 2800)
  }

  async function showSaveBar(creds) {
    // Nothing to save when the password is the one Vaultic just filled.
    if (creds.password === globalThis.__vaulticFilled) return
    const found = await chrome.runtime.sendMessage({ type: 'findLogins', url: location.href }).catch(() => null)
    const known = Boolean(creds.username) && (found?.logins || []).some(
      (l) => l.username.toLowerCase() === creds.username.toLowerCase()
    )
    document.querySelector('.vaultic-savebar')?.remove()
    const bar = document.createElement('div')
    bar.className = 'vaultic-savebar'
    bar.innerHTML = `
    <div class="vaultic-savebar-text">
      <strong>${known ? 'Update password in Vaultic?' : 'Save to Vaultic?'}</strong>
      <span>${escapeHtml(creds.username || '(no username)')} · ${escapeHtml(location.hostname)}</span>
    </div>
    <div class="vaultic-savebar-actions">
      <button type="button" class="vaultic-btn-ghost" data-act="dismiss">Not now</button>
      <button type="button" class="vaultic-btn-primary" data-act="save">${known ? 'Update' : 'Save'}</button>
    </div>
  `
    bar.addEventListener('click', async (e) => {
      if (!e.isTrusted) return
      const act = e.target.closest('[data-act]')?.dataset.act
      if (act === 'dismiss') {
        bar.remove()
        return
      }
      if (act === 'save') {
        const result = await chrome.runtime.sendMessage({
          type: 'saveLogin',
          service: location.hostname.replace(/^www\./, ''),
          username: creds.username,
          password: creds.password,
          url: location.origin
        })
        bar.remove()
        if (result?.queued) showToast(result.message)
        else if (result?.ok) showToast(result.updated ? 'Password updated in Vaultic' : 'Saved to Vaultic')
        else showToast(result?.message || 'Could not save')
      }
    })
    document.documentElement.appendChild(bar)
  }

  function wireForms() {
    findPasswordFields().forEach((pw) => {
      ensureFillButton(pw)
      const form = pw.form
      if (!form || form.dataset.vaulticFormWired) return
      form.dataset.vaulticFormWired = '1'
      form.addEventListener(
        'submit',
        () => {
          const userField = findUsernameField(form, pw)
          const username = userField?.value?.trim() || ''
          const password = pw.value
          if (password && password.length >= 1) {
            STATE.lastCreds = { username, password, at: Date.now() }
            setTimeout(() => {
              if (STATE.lastCreds && Date.now() - STATE.lastCreds.at < 8000) {
                showSaveBar(STATE.lastCreds)
              }
            }, 400)
          }
        },
        true
      )
    })
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'fillCredentials') {
      const result = fillCredentials(message.username || '', message.password || '')
      if (!result.ok) return false
      showToast(message.totp ? 'Filled — TOTP copied' : 'Filled from Vaultic')
      sendResponse(result)
      return true
    }
    return false
  })

  wireForms()
  const observer = new MutationObserver(() => wireForms())
  observer.observe(document.documentElement, { childList: true, subtree: true })
})()
