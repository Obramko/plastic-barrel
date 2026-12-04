# Security

## Reporting a vulnerability

Please report security problems privately, not in a public issue or pull request.

Use GitHub's private reporting: open the repository's **Security** tab and choose **Report a
vulnerability**, or go straight to
<https://github.com/Obramko/plastic-barrel/security/advisories/new>. Only the maintainers see the report.

Tell us:

- what an attacker can do, and what they need first (an account, a role, access to the farm's network);
- the version or commit, and how the manager runs (the published images, a build of your own, behind
  which proxy);
- the steps to reproduce it, with requests or a short script if you have them.

You will get an answer within a week. We fix the problem in a new release and publish a GitHub security
advisory with it, crediting you unless you would rather not be named. Please give us time to release the
fix before you talk about the problem in public.

## Supported versions

Fixes go into the next release only. Upgrade to the latest release to get them; the
[upgrade steps](docs/user/en/running-the-server/docker-compose.md) say how to back up first.

## Scope

In scope: the server, the web app, the Telegram and Google Chat bots, the OrcaSlicer plugin, the Docker
images and the Compose file in this repository.

Not in scope:

- Klipper, Moonraker, Spoolman, OrcaSlicer and other projects the manager talks to. Report those to
  their own maintainers.
- Things a person with a role can do by design, such as an admin running the printer macros the farm
  allows.
- A farm whose port 8080 is open to the internet. The install docs say to put HTTPS in front of it.
