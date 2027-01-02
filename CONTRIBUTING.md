# Contributing

Bug reports, ideas and pull requests are welcome. Found a security problem? Please follow
[SECURITY.md](SECURITY.md) instead of opening an issue.

## Report a bug

[Open an issue](https://github.com/nineria/ostler/issues) with:

- what you did, what you expected and what happened
- the output of `./ostler version` (or the commit, if you built it yourself), and your system (macOS or Linux,
  Intel or Arm)
- the service from `ostler.json` and the log lines around the problem, if they matter

Remove passwords, tokens and private addresses first. Logs and commands often contain them.

## Change something

For anything bigger than a small fix, open an issue first, so you don't spend time on something that doesn't
fit. [What it is not](README.md#what-it-is-not) lists what Ostler leaves out on purpose.

You need Go 1.24 or newer, Node 20 or newer, and [pnpm](https://pnpm.io). Fork the repository, then:

```bash
git clone https://github.com/<you>/ostler.git && cd ostler
git switch -c my-change origin/develop
make
```

Only one Ostler runs at a time for each home folder. To try your build next to the one you use, give it an
empty home, another port and the demo services:

```bash
HOME=$(mktemp -d) OSTLER_PORT=8099 OSTLER_CONFIG=examples/demo/ostler.json ./ostler
```

Then open <http://127.0.0.1:8099>. [AGENTS.md](AGENTS.md) says what each file does.

## Open the pull request

- Run `make check`. GitHub runs it too, on Linux and macOS.
- Add a test for new behavior in the Go code.
- Open it against `develop`, not `main`, and say what changes for the person using Ostler.
- For a change to the page, add a screenshot in light and dark.

Your contribution is published under the [MIT license](LICENSE).
