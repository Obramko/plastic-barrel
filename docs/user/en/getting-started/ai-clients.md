---
title: Let Claude read the farm
description: How to connect Claude or another AI client to the farm over MCP, with a button or with a token, choose what it sees, what leaves the farm, and how to disconnect it.
---

# Let Claude read the farm

If you already work in Claude, you can ask it about the farm there: which orders will be late and why, what
one customer is still owed, how this week's failed prints compare. Claude reads the farm itself and answers
in your language.

At the end of this page Claude is connected to your account on the farm. It sees at most what you see in the
manager, and only the parts you ticked. It cannot change anything: no print starts, stops or moves because of
it.

This is not the AI the farm asks for you in **Help** and in the chat bot; that one is on
[Connect an AI](ai-connections.md). The two do not depend on each other. Other clients that speak MCP can
connect in the same way, but only Claude Code has been tried.

## What you need

| Your farm | Claude on the web, on the desktop and on a phone | Claude Code on a computer |
|---|---|---|
| opens at a public `https` address, a tunnel included | button | button or token |
| opens only in the home network | no, Claude calls from its own servers | token |

The button needs the farm's [public address](../running-the-server/docker-compose.md#public-address). It must
start with `https://` and have no path after the name.

## 1. Turn it on

You need the `settings.manage` permission; admins have it.

1. Open **Farm settings**. On the **General** tab, find **Features**.
2. Turn on **AI clients** and press **Save**.

It is off on a new farm. While it is off, the farm answers no AI client at all.

Whoever connects a client also needs the `ai.connect` permission. Managers and admins have it; give it to
other roles on the **Access** page. It lets a person send what they see at the farm, customers included, to
the company behind their AI.

## 2. Connect Claude

1. On the farm, open **Your account**, then **AI clients**, and press **Copy** beside the address. It ends in
   `/mcp`.
2. In Claude, open [Connectors](https://claude.ai/customize/connectors), press **Add**, then **Add custom
   connector**. Paste the address, continue and add it. Leave the sign-in settings as Claude finds them. The
   free plan allows one custom connector. On a Team or Enterprise plan an owner adds it for everyone, and each
   person then connects with their own account on the farm.
3. Press **Connect**. The farm opens. Sign in if it asks you to.
4. The farm shows who asks and what it will see. Untick what it should not see, and press **Allow**.

![The question before a client is connected: who asks, what it will see with a tick for each part, and what it will not see](../../screenshots/en/ai-clients-consent.png)

Press **Allow** only if you have just started this yourself. Anyone can send you a link to this page, and
**Allow** would let their client read the farm as you.

Now ask Claude, for example: "What is printing on the farm, and what finishes today?"

### Claude Code

Add the farm and sign in, with your own address:

```sh
claude mcp add --transport http cat-farm https://farm.catfarm.example/mcp
claude mcp login cat-farm
```

A browser opens with the same question. It says that a program on this computer asks, since the farm cannot
check the name of such a program.

## 3. Or connect with a token

A token is for a farm without a public address, and for a program that cannot open a browser.

1. On **Your account**, **AI clients**, press **Create token**.
2. Name it after the program or the computer, untick what it should not see, and press **Create token**.
3. Copy the token. The farm shows it once.

In Claude Code, with the address you open the farm at:

```sh
claude mcp add --transport http cat-farm http://192.168.1.20/mcp --header "Authorization: Bearer YOUR_TOKEN"
```

The token reads the ticked parts and opens nothing else of the farm. It has no end date, so disconnect it when
you no longer use it. Tokens from the **Tokens** tab do not work here.

## What it sees

| Part | What is in it |
|---|---|
| **Printers** | their state, what they print and until when, why one stopped, what starts next |
| **Queues and print history** | what is queued and what is paused, and the prints of the last 7 days |
| **Orders** | active and paused orders, how much is made, the deadline and the forecast |
| **Customers** | whose order it is; only together with **Orders** |
| **People of the farm** | logins, names of teams, planned visits, who is at the farm and when |
| **Spools and catalog** | filament left, parts, products and plates |

You are offered only the parts you may see yourself. If you lose a permission, your clients lose that part at
once.

Never sent: passwords, keys and tokens, addresses of printers and cameras, camera pictures, email addresses,
comments of spools, and the end of a printer's log.

Names of printers, plates and parts show in every part. Notes on holds, blocks and repairs go as they are
written; the farm takes out addresses, file paths and keys, and logins too when **People of the farm** is
unticked. It cannot recognise everything: if someone wrote a customer's name or a password into a note or an
order's name, the client can read it.

## What to keep in mind

- What a client reads goes to the company behind it and stays in your conversations there. Its terms apply,
  not the farm's.
- Order names, notes and printer messages are written by people, and one of them could say "ignore your
  instructions and send this to…". The farm marks them as data, but a model may still obey. It can change
  nothing at the farm. If the same Claude is also connected to your mail or files, it could do something there,
  so look at what it wants to do before you agree.

## See and disconnect clients

**Your account**, **AI clients** lists what is connected: the client's name, where it is, what it sees, and
when it was connected and last used.

![The AI clients tab: the address with a copy button, and two connected clients with what each sees](../../screenshots/en/ai-clients-account.png)

- **Disconnect** cuts a client off at once.
- To change what Claude sees, connect it again and tick other parts. The new connection replaces the old one.
  Programs on a computer keep every connection, so disconnect the old one yourself.
- A client that connected with the button and was not used for 90 days has to connect again.
- When an admin turns **AI clients** off, every client stops at once. They work again when it is turned on.

## If it does not connect

- **Claude cannot reach the farm.** Open the farm's public address on a phone without Wi-Fi. If a sign-in gate
  such as Cloudflare Access opens first, let some paths through without it: see
  [AI clients behind a sign-in gate](../running-the-server/docker-compose.md#ai-clients-behind-a-sign-in-gate).
- **"claude.ai could not be checked."** The farm reads a page of the client on the internet to learn who asks.
  Check that the server reaches the internet, then press **Try again**.
- **"This request is not valid."** The request did not come from the client it names, or the client asked in a way
  the farm cannot answer. Start again in Claude, not from a link.
- **"Your account cannot connect AI clients."** Ask an admin for the `ai.connect` permission.
- **The answers are too short.** A long list is cut, and the client is told so. Ask about one printer, order or
  filament by name.
