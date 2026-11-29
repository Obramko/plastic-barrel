# `pkill -f` can kill the shell that runs it

## What we tried

An agent stopped its own background check with `pkill -f "full-check.sh"` and with
`pgrep -f … | xargs kill`, in the same shell call that also mentioned the script.

## What went wrong

Agent tools run each command as one `bash -c '<whole command>'`, and `-f` matches against that full
text. The pattern matched the wrapper itself, which killed the call (exit code 144), twice.

## What we do now

Run `pkill` or `pgrep` in a call of its own with nothing else in it, use the bracket trick
(`pkill -f "[v]itest"`), and stop your own background jobs through the tool that started them.
