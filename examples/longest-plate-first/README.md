# Longest plate first

A scheduler that runs outside the farm's server. For each printer the farm asks it about, it takes the
plate that prints longest among those the server says the printer may start now, and it answers the
forecast's imagined situations the same way, so the time bars show its picks. It needs Node 24 and
nothing else.

```bash
PB_URL=http://127.0.0.1:18080 PB_TOKEN=pb_… node examples/longest-plate-first/src/main.ts
```

`PB_TOKEN` is an API token with the permission `scheduler.decide`. Once it runs, give a queue to
**Longest plate first** under the queue's menu, **Scheduler**, on the **Queues** page.

`docs/schedulers/outside-schedulers.md` explains the requests and answers it uses.
