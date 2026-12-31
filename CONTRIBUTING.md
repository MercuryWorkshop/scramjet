# Contributing

The most useful thing you can send us is a detailed issue: which sites break, and what is going wrong underneath. That helps more than a patch.

## Why an issue and not a pull request

Most bugs in scramjet come from a choice made earlier, like how a script is rewritten, when a frame is hooked, or how a caller is found. We know what else was tried and what it cost, and most of that isn't written in the code. So a patch that fixes the site in front of you is often one we have already ruled out, and nearly every pull request from outside gets closed. What it shows us about the bug is worth a lot, and an issue shows it better.

## A good issue

One issue for each cause, with:

- **Every site where it happens.** The exact address, not only the domain, and what to click or type there. If you'd rather not name a site, say so and describe a small page that does the same.
- **What happens,** and what the same browser does without scramjet.
- **What's underneath,** as far as you got: the first error in the console, the request that fails, the header or the line of the site's script that it depends on, the smallest page that shows it, the place in scramjet's code. A guess is fine if you call it one.
- **How you know.** Keep what you saw happen apart from what you only read in the code.
- **Versions:** scramjet's version and build, your browser, and the transport (libcurl or epoxy).

Try it in the [playground](https://scramjet.mercurywork.shop) first. If it works there, the problem is in your setup or already fixed. Then search the issues, closed ones too. If yours is there, a comment with another site or a closer look at the cause is just as good as a new issue.

A broken build is worth an issue as well: the command, its output and your system are enough.

A difference from a web standard matters when a site depends on it. Without a site it goes to the end of a long list.

## If you open a pull request anyway

**Small fixes can be merged,** if they are obviously right at a glance, stay out of the code in `packages/core`, and don't change how scramjet proxies anything: a broken build step (also core's), a wrong line in the documentation, a plain mistake in the demo.

**Anything else** we read for what it tells us about the bug, and close. That's no judgement of your work. The template asks for the same things as an issue, because that is the part we use.

**Patches for one site are welcome.** If you, or your agent, got one site working and ignored everything else, open it as `[site] example.com`. It can be as hacky as it needs to be. We close these right away too, but comparing them with what we have helps us find the real cause. Say what was broken, what works now, and which of the changes made the difference.

## If an agent does the work

That's fine. [AGENTS.md](AGENTS.md) tells it what we need. Read what it wrote before you send it, say that an agent wrote it, and be around for questions.

Please don't point an agent at this repository to "find issues". It will find some, we have most of them on our list, and without a site behind them they only take time away from the ones that break something. Batches like that are treated as spam.
