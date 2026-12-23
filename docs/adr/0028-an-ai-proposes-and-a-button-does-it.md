# 0028. An AI proposes, and a person's button does it

Status: Accepted · Date: 2026-12-23 · Spec: Commands to the farm in plain words design

## Context

People want to tell the farm what to do in the chat with its bot: put parts into a queue, pause a print, correct a
count. A language model reads such words well enough to be useful and gets some of them wrong. A wrong answer to a
question is an annoyance; a wrong command cancels ten hours of printing. Chats also carry texts of other people, such
as a customer's message forwarded for its numbers, and a model can be talked into things by a text it reads.

The farm also has two sets of descriptions of itself for models: the prompts of its own questions, and the tools AI
clients read over MCP.

## Decision

- A model's work ends with a proposal: the name of an action and the person's words for each thing in it. The
  farm looks those words up in its own data, asks with buttons when several fit, and writes everything a person
  reads. The model's sentences are never shown.
- A proposal is a row in the database (`proposals`) with a revision. A press carries the revision it was made on, so
  a button of an older state does nothing, and a proposal runs once.
- Pressing runs the app's own route as that person, with their permissions, after the farm has looked at its state
  again. There is no second implementation of an action.
- What to do comes from the person's own words. A forwarded or quoted text is data for the command and never decides
  the action.
- The actions stand in one catalog in the core, next to the tools that read the farm. The smart mode calls the same
  reading tools as AI clients do. The actions stay hidden from MCP until a client can show a proposal.
- A proposal belongs to a person and a chat, and nothing in it names a bot or an AI, so another client can show it.

## Consequences

Every command costs a press, also when the model understood it perfectly.

A new action needs a handler that looks things up, asks, checks again and can say what happened. Handing a model an
HTTP route would be less work.

A mode or a model can be changed without a risk to the farm: a weaker one asks more or gives up, and what it
may do stays the same.

The farm keeps the proposals that ran, and deletes the others after seven days. The words of the message are not
kept with them.
