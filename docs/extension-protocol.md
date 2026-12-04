# Extension protocol v2

How the website and the popup talk to the extension's service worker: every
message, who may send it, and what it answers. Protocol 2, extension 1.0.6.
Extensions older than 1.0.4 (store 1.0.2) are not supported since 1.0.6: the
website treats one as no extension at all, and the worker no longer answers
the three messages only they and the websites of their day sent.

The worker's side is `extension/messages/` (one module per message, routed by
`registry.js`, senders classified by `senders.js`). The website's and the
popup's side is `src/extensionClient.js`. A new message is a module there and
a line in `MESSAGES` (`registry.js`), and a row here.

## Messages

A message is an object whose kind is in `type` or `action` (either). Every reply is `{ success: true, ... }` or
`{ success: false, error }`.

| Message | From | Payload | Reply | Since |
| --- | --- | --- | --- | --- |
| `ONEXTAP_SYNC_DATA` | site | `{ payload }`: the active profile, flat `user_profile` shape | `{ success }`. Files the payload into `onextap_profiles` as the active profile (`extension/profileSync.js`) and writes the `user_profile` mirror. No object payload: `{ success: false, error: 'No profile payload' }`. | 1.0.2 |
| `ONEXTAP_HELLO` | site, popup | `{}` | `{ success: true, version, protocol: 2, capabilities }`. `version` is the manifest's. | 1.0.4 |
| `OPEN_COVER_CUSTOMIZER` | content script only, top frame | `{ job: { company, role, description, url } }`, read off the job page | `{ success: true }`: the job is kept for the dashboard, which opens next to the job's tab. `'No job to hand over'`, `'Only from the top frame'`, `'Could not open the dashboard'`. See the handoff below. | 1.0.4 |
| `GET_COVER_HANDOFF` | site only | `{ id }` | `{ success: true, job }`, once: the entry is deleted on read. Unknown, already read or expired: `{ success: false, error: 'This job has expired or was already opened' }`. | 1.0.4 |
| `ONEXTAP_WIPE_LOCAL` | site only | `{}` | `{ success, removed }`: every key in `src/localKeys.js` is removed from `chrome.storage.local`; `removed` names the ones that held something. Capability `wipe-local`. See The wipe. | 1.0.4 |
| `ONEXTAP_GET_PROFILES` | site only | `{}` | `{ success: true, onextap_profiles, user_profile }`, read from `chrome.storage.local`, each `null` when unset. Read-only. Capability `profile-read`. See The restore. | 1.0.6 |
| `ONEXTAP_SET_FORMS_PASS` | site only | `{ pass }`: Premium's pass for custom forms from `GET /api/forms-pass`, or `null` | `{ success: true }`: stored under `onextap_forms_pass`, or removed for `null`. Anything but a string of up to 4096 characters or `null`: `{ success: false, error: 'Invalid forms pass' }`. Stored unchecked: the popup verifies it before each autofill (`src/formsPass.js`). Capability `forms-pass`. See Custom forms. | 1.0.6 |
| `MOUNT_COVER_BUTTON` | popup → content script (`tabs.sendMessage`) | `{}` | `{ success: true, mounted }`: whether the "Customize cover letter" button is on the page now. Never passes through the worker, which answers it "Unknown action". | 1.0.4 |

Anything else, `PARSE_RESUME`, `SCRAPE_ACTIVE_TAB` and
`GENERATE_IMPROVED_ANSWER` among them (answered until 1.0.5):
`{ success: false, error: 'Unknown action: <kind>' }`.

A message from a sender its row does not name:
`{ success: false, error: 'Not accepted from this sender: <kind>' }`.

`ONEXTAP_HELLO` is accepted from the popup as well as the site (§3 lists the
site only): `getExtensionInfo()` is a `src/` module and runs in the popup too,
and the reply is read-only.

**Who sends them today.** This repo's website sends `ONEXTAP_HELLO`,
`ONEXTAP_SYNC_DATA`, `GET_COVER_HANDOFF`, `ONEXTAP_WIPE_LOCAL` and
`ONEXTAP_GET_PROFILES`; the popup sends `ONEXTAP_HELLO`, and
`MOUNT_COVER_BUTTON` to the content script, and the content script
`OPEN_COVER_CUSTOMIZER`.

## Senders

The worker sorts every sender into one of three kinds
(`extension/messages/senders.js`) before it looks at the message's row:

- **popup**: a page of this extension, on `chrome.runtime.onMessage`, with
  `sender.id === chrome.runtime.id` and `sender.url` under
  `chrome-extension://<id>/`. The popup counts even when it is opened in a tab.
- **content script**: on `chrome.runtime.onMessage`, `sender.id` ours, in a tab
  whose page is not ours.
- **site**: a web page on `chrome.runtime.onMessageExternal`, with no
  `sender.id`, and `sender.origin` (or, without it, `sender.url`'s origin) on
  the build's own allowlist.

Chrome already refuses external messages from origins outside
`externally_connectable.matches`; the worker checks again as defence in depth.
The allowlist is read from the running build's manifest
(`chrome.runtime.getManifest()`), so a release manifest without the localhost
entries narrows it with no code change. In a dev build it is
`https://www.onextap.com`, `https://onextap.com` and `http://localhost:5173`;
the release build (`npm run build:release`, `scripts/releaseManifest.js`)
drops `http://localhost:5173`.

Nothing else is accepted: another extension, a page off the list, an internal
sender with another id.

## Capabilities

What `ONEXTAP_HELLO` reports, collected from the registered messages (each
module may name one):

| Capability | Means | Named by |
| --- | --- | --- |
| `profile-sync` | Dashboard edits reach the popup, also after its first open (`ONEXTAP_SYNC_DATA` into `onextap_profiles`) | `syncData.js` |
| `cover-handoff` | The job-page button hands a job to the dashboard's cover-letter workspace | `openCoverCustomizer.js`, `getCoverHandoff.js` |
| `wipe-local` | Deleting the account can clear the extension's storage | `wipeLocal.js` |
| `profile-read` | The dashboard can take the extension's profiles when it has none (`ONEXTAP_GET_PROFILES`) | `getProfiles.js` |
| `forms-pass` | The dashboard can hand over, or take back, Premium's pass for custom forms (`ONEXTAP_SET_FORMS_PASS`) | `setFormsPass.js` |

The first three arrive together in 1.0.4, `profile-read` and `forms-pass` in 1.0.6.

## Custom forms

Custom forms (My Profiles, Premium) are profile data and sync with the
profile. Whether autofill may use them is not: the server signs a pass,
`base64url(claims).base64url(signature)` with claims `{ use: 'custom-forms',
exp }`, ECDSA P-256 over the first part (`server/lib/formsPass.js`, key
`FORMS_PASS_PRIVATE_KEY`). The dashboard fetches it from `GET /api/forms-pass`
on every visit by a Premium account and hands it over with
`ONEXTAP_SET_FORMS_PASS`; a free account's visit sends `null`. The popup
verifies it against the public key built into the extension
(`VITE_FORMS_PASS_PUBLIC_KEY`, `src/formsPass.js`) before each autofill and
sends the content script no forms without a valid, unexpired one. A pass
lasts 31 days. Editing `chrome.storage.local` cannot make one; only a
modified extension can skip the check.

## The website's view

`getExtensionInfo()` in `src/extensionClient.js` sends `ONEXTAP_HELLO` and
resolves (never rejects) with `{ state, version, protocol, capabilities }`:

- `current`: `ONEXTAP_HELLO` answered, with `version` and `capabilities`.
- `absent`: no `chrome.runtime` at all (the website without the extension,
  Node), `chrome.runtime.lastError`, any other reply (an extension older than
  1.0.4 says "Unknown action"), or no reply within 1.5 s. Not installed, not
  reachable, or not supported.

It asks on every call: the extension can be installed or updated while the
page is open.

`syncProfileToExtension()` sends the sync to `current`, and to `absent` only
when the handshake merely timed out (a service worker still waking), and
reports `synced` only for a `current` extension with `profile-sync` that
confirmed it. The dashboard's status after a save (My Profiles):

| State | Status |
| --- | --- |
| `current`, confirmed | "Saved and synced to the extension" |
| `current`, not confirmed | "Saved here — the extension didn’t confirm the sync" |
| `absent` | "Saved on this device" |

A profile with no first name, email or saved answer (`hasSavedProfile()` in
`src/profileStore.js`) is never sent: `syncProfileToExtension()` resolves
`{ state: null, synced: false }` at once, and My Profiles says "Saved on this
device". A cover letter alone doesn't count, so templates added to a blank
profile reach the extension once it has a name, email or answer. See The
restore for why.

## The restore

Log out clears the website's copy of the profiles (`user_profile` and
`onextap_profiles` in its localStorage) and leaves the extension's. So does
clearing the site's data, and a first visit from another browser profile
starts with none. Up to 1.0.5 the dashboard then started blank, and its next
save, even one cover-letter template, synced the blank profile over the
extension's copy (`ONEXTAP_SYNC_DATA` files the payload's fields, answers
and letters over the active profile's): the profile was gone from both.

Two fixes, one per side:

- **Website, any extension.** A blank profile is never synced (above).
- **Extension 1.0.6, `profile-read`.** At boot, after sign-in and before any
  workspace opens (a workspace makes a blank store when there is none),
  `restoreFromExtension()` in `web/dashboard/js/services.js` checks the
  website's store. When no profile in it has a name, email, answer or cover
  letter, it asks `ONEXTAP_GET_PROFILES` (`readExtensionProfiles()` in
  `src/extensionClient.js`: the handshake and the read wait up to 1.5 s each)
  and writes both keys into localStorage. Nothing comes back from an older
  build, and the dashboard starts blank as before.

The extension's copy belongs to the browser, not to an account: another
account signing in on the same browser is shown it too, as anyone opening the
popup is. The privacy page (§08) says so.

## Extension ID (item 29)

`resolveExtensionId()`:

- On the website outside `localhost` and `127.0.0.1`: always
  `EXTENSION_ID_FALLBACK` (the store build), whatever `?extensionId=` says.
- On `localhost` or `127.0.0.1`: `?extensionId=` wins when it is an extension
  ID (32 letters a–p), for unpacked builds; else the store's.
- Inside the extension (the popup at `chrome-extension://<id>/`): itself,
  `chrome.runtime.id`, and messages go by the one-argument `sendMessage`. Never
  the store's ID: an unpacked popup messaging it would reach a different
  extension.

So on a dev setup the dashboard reaches an unpacked build only when the
address carries its ID: the popup's "Open Dashboard" and the handoff's tab
add it. A tab opened another way (the sign-up confirmation email's link, in
the real run) asks the store's ID, finds nothing, reads `absent`, and a save
says "Saved on this device". Production has no such case: the site and the
store build agree on the ID.

## Resume parsing (item 31)

`src/resumeParse.js` sends every resume straight to `POST /api/parse-resume`
from the website, with or without the extension, never through the
extension's worker. The popup has no resume upload. Since 1.0.6 the extension
makes no network request of its own, and the store build has no
`host_permissions`.

## Popup → content script

`content.js` (`public/content.js`) is injected on demand into the active
tab's top frame (`chrome.scripting.executeScript({ files: ['content.js'] })`,
no `allFrames`), and answers the popup over `chrome.tabs.sendMessage`. These
never pass through the worker, and ship in the same build as the popup that
sends them.

| Message | Reply |
| --- | --- |
| `AUTOFILL_TRIGGERED { profile }` | `{ success, filled }`, asynchronously (the listener returns `true`): it replies once the custom dropdowns have been opened and answered, a few seconds on a long form; then mounts the cover-letter button |
| `DETECT_SECTIONS` | `{ success, sections: { personalInfo, education, workExperience, openEnded, coverLetter } }` |
| `FILL_COVER_LETTER { text }` | `{ success }`, false when no field matched |
| `MOUNT_COVER_BUTTON` | `{ success, mounted }` (also read from `type`) |
| `SCRAPE_CONTEXT` | `{ success, context: { company, description } }`, from `scrapePageContext()` |

## The scrapers

`scrapePageContext()` (`public/content.js`, for the job-page button) gives
`{ company, description }` from its `SELECTORS` literal, the `*Academic`
lists included (`test/rules/scraper-behaviour.test.js`). Until 1.0.5 the
worker held a second copy, `scrapeJobPage()`, for `SCRAPE_ACTIVE_TAB`.

- **Company:** `og:site_name`, else the first company selector with text,
  else the last part of the title.
- **Description:** the longest text among the description candidates (job
  board classes, `article`, `main`, and essay markup) that is not itself an application control and, for the job-ad
  candidates, holds none (`SELECTORS.formControls`: `textarea,
  input[type="file"]`: an application asks for prose or a file; a search
  box, a filter or a newsletter field does not count). An essay candidate
  (`descriptionAcademic`) may hold its own textarea, one at most: on an
  essay page the wrapper is the prompt, and what is typed in a textarea is
  not in `innerText`; one holding several is a whole form. On a page with no
  such candidate, the
  page's text, but only if the page has no application control at all;
  otherwise `''`.
  Whitespace collapsed, capped at 8,000 characters.

The form-controls rule came from the real run on 2026-10-20: Lever's `/apply`
page matched no candidate, so the description was the whole page (a cookie
notice, the form's questions); and on Greenhouse `<main>`, holding the
application form, outran the description `div` and brought the form's
questions with it. Now an application form with no job ad outside it gives
`''`, and the dashboard asks for the description (The cover-letter handoff,
below). Known trade-offs: a job ad whose only candidate (`main`) holds an
application control gives `''` too; and since the completion plan's B6-1
exempted the `*Academic` candidates, a job application page whose one
question sits in an `essay` or `personal-statement` class with its textarea
gives that question as the description (the scraper does not know the
application type).

## The cover-letter handoff

A button on the job page takes the job to the dashboard's Cover Letter
workspace, filled in.

**The button** (`public/content.js`). `content.js` mounts one "Customize
cover letter" button when the popup sends `MOUNT_COVER_BUTTON` (it does on
opening over an http(s) tab) and after `AUTOFILL_TRIGGERED`, if the page is
not the Onextap site itself (an `externally_connectable` origin, where the
button would lead back to the page it is on) and has a cover-letter field:
found by `findCoverLetterField()`, the function
`FILL_COVER_LETTER` fills through, by its keywords only (filling also falls
back to the largest empty textarea; the button does not, or it would sit
under any textarea on any page). The host element is appended to `body`,
never inside the form, and is `position: fixed` with a closed shadow root:
it takes no room in the page and moves nothing, the page's styles and scripts
do not reach it, and every word in it is the extension's own. It sits inside
the field's bottom-right corner (the owner's choice at checkpoint 13: under
the field it covered the next field's label), clear of a textarea's resize
grip, on the part of a tall field that is on screen, and centred on the
right end of a field too short to hold it; it follows the field (scroll, resize, `ResizeObserver`, and a
`MutationObserver` on the field's own `disabled`, `readonly`, `hidden`,
`style` and `class`); it hides while the field is hidden or disabled, while
the field is in the top layer, or while something the page pins in place (a
sticky header, a modal) is where it would go, and it goes when the field does. Mounting again keeps one button, also after an extension reload
left an older copy's host behind. The button is a `<button type="button">`
with an `aria-label` naming Onextap; × hides it until the page loads again.

**The button's known limits.**
- A form in the top layer (a `<dialog>` opened with `showModal()`, an open
  popover, a fullscreen element) gets no button: that layer draws over
  `<body>`, where the host is, and the host is not moved into the page's own
  elements.
- A `transform` or `filter` on `html` or `body` makes `position: fixed`
  relative to the body instead of the viewport, so after a scroll the button
  can sit away from its field.
- It hides wherever a fixed or sticky element that does not contain the field
  covers its spot, a sticky bar inside the same form included.
- Over the field, it covers the last words of a long letter typed into the
  corner; × hides it.
- A class toggled on one of the field's ancestors that hides it without
  changing its size is noticed at the next scroll or resize.

**The click.** `scrapePageContext()` reads the company and description (The
scrapers, above: `''` on an application form with no job ad), the button's
own `scrapeRole()` the role (a job-title heading, else the title), and the
page's address is the `url`. Then `OPEN_COVER_CUSTOMIZER`. A failure shows in
the button's own UI: the page could not be read, the extension was updated
since the page loaded (reload it), or the dashboard did not open.

**The worker** (`extension/messages/openCoverCustomizer.js`) stores
`chrome.storage.session["coverHandoff:<uuid>"] = { job, createdAt }`, which
expires after 30 minutes, and opens
`${DASHBOARD_URL}?view=cover&handoff=<uuid>&extensionId=<runtime id>` next to
the job tab (`index + 1`, its window, the job tab as opener). Session storage
because content scripts cannot read it and it empties when the browser
closes; each new handoff also sweeps the expired ones. The job text is
stripped of markup (with the contents of `script`, `style` and the like),
control and bidirectional-override characters, and capped (company 120, role
160, description 20,000 characters, company and role on one line); `url` must
be http(s), at most 2,048 characters, and loses any credentials. Nothing
leaves the device: job text isn't profile data, there's no new destination,
and the privacy page needs no change (CLAUDE.md rule 8).

**The read** (`extension/messages/getCoverHandoff.js`). `GET_COVER_HANDOFF`
takes an id of `crypto.randomUUID()`'s shape (anything else is refused
without reading storage), deletes the entry on that first read, expired or
not, and gives the job only if it is under 30 minutes old. Two reads at once
get it once. Unknown, used and expired get the same answer.

**The dashboard.** `web/dashboard/js/main.js` moves `handoff` from the
address into the tab's `sessionStorage` (`onextap_cover_handoff`) before the
sign-in check, with `history.replaceState`, so a signed-out visitor goes
through sign-in (which carries the rest of the address as `next`) and comes
back to it; a waiting handoff opens the Cover Letter workspace even without
`?view=cover`. Once the account is confirmed, the workspace
(`web/dashboard/js/ws/cover-letter.js`) takes the id and asks
`GET_COVER_HANDOFF` only when `getExtensionInfo()` says `current` with
`cover-handoff`. It fills company, role and description and says "Filled
from the job page: check it before personalising"; personalising is still
the user's click. With an empty description it fills the company and role
and says the page had no job description on it, to paste one below
(Personalise stays off until there is one). Expired or used: "The job page's
details have expired", with what to do. No extension that can answer: it
says so, and to paste the description.

**Top frame only.** `content.js` is injected into the tab's top frame
(`activeTab` with `scripting`, no `allFrames`), so a cover-letter field inside
an iframe gets no button, and the worker refuses `OPEN_COVER_CUSTOMIZER` from
any other frame. That leaves out a form a careers page embeds from its
applicant-tracking system's own site: `activeTab` grants the tab's top origin
only, and reaching the embed would take host permissions for those sites,
which the extension does not ask for (and a permission change is an
escalation, CLAUDE.md). The real run most likely met this: MyGreenhouse
(`my.greenhouse.io`, the job seekers' portal, behind its sign-in) showed no
button, its form apparently not in the top frame, while a posting on
`job-boards.greenhouse.io` showed it and handed the job over.

**Tests.** `test/extension/coverHandoff.test.js`: sanitising, the expiry, the
one-time read, the sender checks, through the registry and through the
worker, and what can be checked of the button's code without a browser.
`web/tests/cover-handoff.spec.js` (`npm run test:e2e:extension`): a job page
with a cover-letter field, the popup, the button, the dashboard filled in,
personalising (stubbed), saving, the version in the popup's Cover tab, and
Fill into the page; the same arrival signed out, through sign-in; an
application form with no job ad, which hands over no description and gets
the dashboard's "paste the description" note; and no button on a page
without a cover-letter field, or on the site itself.
`test/rules/scraper-behaviour.test.js` runs the scraper on stub pages, the
form-controls rule included.

## The wipe

Deleting the account also clears the extension's copy in this browser (the
owner's decision, completion plan D10). Logging out does not: it leaves the
extension alone, as it always has (see The restore).

**The keys.** `src/localKeys.js` defines every key Onextap writes to
`chrome.storage.local`, once: the stores import their key from it, and
`LOCAL_KEYS` lists them all: the profile store (`onextap_profiles`)
and its `user_profile` mirror, the resume library (`onextap_resumes`), the
settings (`onextap_application_type`, and `src/consent.js`'s two flags, which
nothing writes yet), and the Supabase session, `sb-<ref>-auth-token`. The
session key comes from `src/supabaseSessionKey.js`, which
`src/supabaseClient.js` passes as its `storageKey`; its value is supabase-js's
own default, so naming it moved no session. The avatar is not on the list: the
dashboard keeps it in the website's `localStorage`, never in the extension.
`test/extension/localKeys.test.js` runs every store's writes against the list,
and fails when a module in `src/` writes under a key it lacks.

**The worker** (`extension/messages/wipeLocal.js`) removes every key on the
list, leaves anything else in its storage, and replies
`{ success: true, removed }`, `removed` naming the keys that held something.
From the site only; the popup and content scripts are refused. It is the one
message module that imports from `src/`, and only for the key names:
`src/localKeys.js` is a leaf that imports nothing but
`src/supabaseSessionKey.js`, which imports nothing, so no store's code runs in
the worker (`docs/repo-structure.md`, rule 2;
`test/extension/workerImports.test.js`).

**The dashboard** (`deleteAccount()` in `web/dashboard/js/services.js`) sends
it only after `DELETE /api/account` has succeeded, and only to a `current`
extension that reports `wipe-local`; then it clears its own `localStorage` and
signs out, and the page goes home once (the dashboard's `SIGNED_OUT` handler).
The wipe never undoes or blocks the deletion. When it was promised and didn't
happen (no reply within 5 s, `success` not true, or a throw), it is logged and
the dashboard says so before it leaves: an error toast, held about five
seconds, that the account is deleted but the extension couldn't clear its
copy, and that removing the extension clears it. The delete dialog's copy
follows `extensionWipeState()`:

| Extension | The dialog says |
| --- | --- |
| `current` with `wipe-local` (every build since 1.0.4) | it is cleared too |
| otherwise | an extension used elsewhere keeps its copy until removed there |

Only `chrome.storage.local` is cleared. Not cleared: a pending cover-letter
handoff in `chrome.storage.session` (job text, not profile data), which
expires on its own; the popup's dark-mode choice, `onextap_dark_mode`, a
display setting (not profile data) kept in
the popup page's own `localStorage`, which a service worker cannot reach;
and a first-run tour flag, `onextap_tutorial_seen`, that store 1.0.2's popup
left in `chrome.storage.local` (not profile data either).

## Tests

- `test/extension/workerRouting.test.js`: the registry, the sender checks,
  `ONEXTAP_HELLO`, the allowlist.
- `test/extension/extensionClient.test.js`: `resolveExtensionId`,
  `getExtensionInfo` (with and without `chrome.*`, the 1.5 s timeout),
  `syncProfileToExtension`.
- `test/extension/resumeParse.test.js`: parsing through the API on every
  surface.
- `test/extension/coverHandoff.test.js`: the handoff's sanitising, expiry,
  one-time read and sender checks, and static checks on the button in
  `content.js`.
- `test/extension/wipeLocal.test.js` and `test/extension/localKeys.test.js`:
  the wipe, and that its key list covers every key the stores write.
- `test/extension/workerImports.test.js`: the worker reaches into `src/` for
  the key list's two leaf modules only; `content.js` imports nothing.
- `test/extension/getProfiles.test.js`: the restore's read, site only.
- `test/rules/scraper-behaviour.test.js`: `scrapePageContext()` on stub
  job-board, application and essay pages.
- `web/tests/extension.spec.js`, `web/tests/cover-handoff.spec.js` and
  `web/tests/autofill-dropdowns.spec.js`: `npm run test:e2e:extension`.
