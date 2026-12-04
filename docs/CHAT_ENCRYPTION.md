# End-to-end encrypted chat

Chat on claims and advances is end-to-end encrypted. Messages are scrambled in the sender's
browser or app before they are sent, and only the people in that chat can unscramble them. The
server, the database, backups and admins only ever see scrambled text.

## What people see

- A lock and "End-to-end encrypted" above every chat.
- Notifications say "New message on EXP-2026-00012" but never include the text. Chat was never
  emailed, and still isn't.
- Messages sent before encryption was switched on are still shown, marked "sent before
  encryption". The usual 90-day cleanup removes them with the rest of the chat.
- Admins and the audit log cannot read chats.

## How the keys work

There is nothing to set up and no PIN to remember.

1. **Each device has its own key.** The first time someone opens the app in a browser, the
   Android app or the Windows app, it makes a key pair. The private half stays in that browser's
   storage and cannot be copied out, even by the app's own code. Only the public half goes to the
   server.
2. **Each chat has its own key.** The first message on a claim or advance creates a random key
   for that chat. It is locked separately for every device of the employee, the manager, the
   person who typed in a manual claim, and for the Accounts and Director teams.
3. **Teams share one key.** Accounts (and Director) members share a team key, so a new Accounts
   person can read chats that started before they joined.
4. **Keys are passed on automatically.** While the app is open, it checks every minute for
   people in its chats who have a new phone, a new browser or just joined Accounts, and locks
   the chat key for them too.

## Things to know

- **New phone, new browser or cleared browser data.** That device starts without keys. Older
  messages show as "Encrypted message" and a note says the key is on its way. It arrives as soon
  as anyone else in the chat (or anyone in Accounts) has the app open, usually within a minute
  or two.
- **Password reset or Google sign-in** make no difference, because keys don't depend on the
  password.
- **Someone leaves Accounts or is deactivated.** The server stops handing them chat keys and
  scrambled messages straight away.
- **HTTPS is required.** Browsers only allow this kind of encryption on `https://` addresses (and
  on `localhost`). Over plain `http://` the chat shows a note asking to use the https address.
- **What it does and doesn't protect against.** It protects chats if the database or a backup
  leaks, and from anyone with database or admin access. Because the same server also delivers
  the app itself, someone who takes over the server and changes the app could still capture
  messages typed after that. Keep the server patched and its admin access tight.

## Technical summary

- WebCrypto only: ECDH P-256 key pairs, HKDF-SHA-256, AES-256-GCM.
- Keys are wrapped ECIES-style (one-off ECDH key, HKDF, AES-GCM). Each message has a random IV
  and is bound to its chat key id, so it can't be replayed into another chat.
- Tables: `chat_devices`, `chat_teams`, `chat_team_shares`, `chat_keys`, `chat_key_shares`;
  `chat_messages.key_id` marks encrypted messages (migration 0018).
- API: `/chat-keys/*` for devices, team keys and passing keys on;
  `/vouchers/:id/chat/key` and `/advances/:id/chat/key` to start a chat key.
- Browser code: `apps/web/src/lib/chatCrypto.ts` and `apps/web/src/lib/chatKeys.ts`.
