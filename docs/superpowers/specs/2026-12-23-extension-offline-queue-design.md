# Extension offline save queue: design

Date: 2026-12-23. Status: approved by owner. Scope chosen by owner: queue saves only.

## Intent

Today a save made while Vaultic is closed or locked fails and the password is lost. The extension should keep it, encrypted, and hand it over once Vaultic is open and unlocked.

**Goals**
- No login, changed password or bookmark is lost because Vaultic was closed or locked.
- Chrome can add to the queue but cannot read it back.
- One authentication per batch, not one per item.

**Non-goals:** filling or listing logins offline, starting Vaultic from Chrome, syncing between Chrome profiles, changing `crypto.ts` or the `vault.enc` format.

**Must never happen:** a plaintext password in Chrome storage or a log; an item removed before the vault has saved it; an old queued password replacing a newer one in the vault.

## Approaches

| Approach | Trade-off |
|---|---|
| **Encrypt to a vault-held key (chosen)** | Survives a Chrome restart and is unreadable without the unlocked vault. Needs a key pair in the vault. |
| Memory-only (`chrome.storage.session`) | Least code, but the queue is lost when Chrome quits. |
| Offline fill too | Most standalone, but puts a second readable copy of the logins in Chrome, without Touch ID per fill. Rejected by owner. |

## Design

### Key and encryption
- `VaultData` gains `queueKey: { id, publicKey, privateKey } | null`. It defaults to `null` in `EMPTY_VAULT`, `unlock()` and `unlockWithKey()`, and is created on the first request from the extension.
- The key is RSA-OAEP 3072 with SHA-256. Each item has its own random AES-256-GCM key, wrapped by the public key. Chrome uses WebCrypto and the app uses Node `crypto`, so there is no new dependency.
- App-side decryption goes in a new file, `src/main/vault/save-queue.ts`.
- The login lookup reply carries the current key id, and the extension fetches the public key when it differs, so a restored vault with a different key is picked up.

### What Chrome stores
`chrome.storage.local.saveQueue` is a list of `{ id, keyId, wrappedKey, iv, data }`. The site, username, password, title, URL and `queuedAt` are all inside `data`. The limit is 100 items; at the limit the save is refused with a message, and nothing is dropped silently.

### Saving
- `background.js` tries the normal save first. It queues only on `bridge_unreachable` or `locked`. A declined Touch ID is not queued.
- Page message: "Saved in Chrome. Vaultic will add it when unlocked". Bookmark saves from the popup and the right-click menu behave the same way, so the popup's bookmark button must also appear when Vaultic is closed or locked.
- With no stored public key, the save fails with "Open and unlock Vaultic once to turn on offline saving". It never falls back to plaintext.

### Syncing
- A one-minute `chrome.alarms` alarm exists only while items are waiting and sync is not paused. It checks status first and does nothing while Vaultic is closed or locked.
- Sync is marked paused before the batch is sent and resumes only after a clear success. A declined, timed-out or interrupted attempt therefore cannot cause repeated prompts. The popup's Sync button clears the pause.
- The app decrypts the batch, then calls `requireAuth` once. The prompt gives the counts and names up to three sites, for example "add 2 logins and update 1 password saved in Chrome (github.com, figma.com, x.com)", with "and N more" beyond that.
- The app allows one batch at a time and answers `busy` to a second.
- All changes are applied in memory with one `persist()`. The reply lists the result per item, and the extension removes only the items marked `applied`.

### Applying items, oldest first
| Case | Result |
|---|---|
| Same host, username and password already saved | No change, counted as applied. This makes a retry after a lost reply safe, including for logins with no username. |
| One match on host and username, vault password older than the item | Password updated; the old one goes to history |
| One match, vault password changed after the item was queued | Vault password stays; the queued one goes to the front of history |
| No match, or several | New login, as the live save does today |
| Bookmark URL already saved | No change, counted as applied |
| Cannot be decrypted, or invalid | Marked `unreadable`, kept in Chrome, shown in the popup |

"Changed after" uses `passwordChangedAt`, then `updatedAt`, then `createdAt`, **as they were before the batch started**. Otherwise two queued changes to one login would conflict with each other.

Bookmark preview images are fetched after the reply, so a slow site cannot hold up the sync.

### Popup
It shows "3 saves waiting" with **Sync** and **Discard all**, the latter behind a second click because it cannot be undone. Site names are not shown, because Chrome cannot read them. Unreadable items (for example after restoring a backup made before the key existed) get their own line.

### Bridge operations
Both need the bearer token and an unlocked vault:
- `GET /v1/queue/key`: public key and id only. No prompt, because it is not secret.
- `POST /v1/queue`: the batch. Each item is capped at 6,000 bytes before encryption, so a full queue fits the existing 1 MB body limit in one request and one prompt. A batch that changes nothing still prompts; otherwise a token holder could test password guesses silently.

Each is added in all four places: `browser-bridge.ts`, `vaultic-native-host.mjs`, `bridge.js`, `background.js`. The app already reinstalls the native host at every start, so no manual reinstall is needed.

### Permission
`alarms` in `manifest.json`. The manifest `key` is not touched.

## Limits accepted
- Removing the extension or clearing its data loses unsynced items.
- Vaultic must be open and unlocked once with the new extension before the queue works.
- Malware running as the user could still read a password as it is typed. The queue protects stored data only.

## Verification
- `npm run typecheck` and `npm test`. New tests in the throwaway vault: WebCrypto-encrypted item decrypts in the app, each row of the table above, two queued changes to one login, replaying a batch, and an old vault without `queueKey`.
- By hand in Chrome: save with the app closed, save while locked, restart Chrome, unlock, one prompt, decline then Sync, and Discard all. `npm run dev` opens the real vault, so this needs the owner's OK and uses a dummy login.

## Left to the builder
Exact wording, popup layout within the existing styles, and helper names. Update `extension/README.md` to describe the queue.
