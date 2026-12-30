"""Fills an empty home folder with made-up projects and sessions, for the website's screenshots.

    python3 app/scripts/screens/demo.py /tmp/demo
"""
import datetime as dt
import json
import os
import subprocess
import sys
import uuid

home = os.path.realpath(sys.argv[1])
if os.path.exists(home) and os.listdir(home):
    sys.exit(f"{home} is not empty. Give a new folder.")
now = dt.datetime.now(dt.timezone.utc)
env = {"HOME": home, "PATH": os.environ["PATH"], "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null"}
for who in ("AUTHOR", "COMMITTER"):
    env[f"GIT_{who}_NAME"], env[f"GIT_{who}_EMAIL"] = "Sam Example", "sam@example.com"


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def git(repo, *args, ago=0.0):
    when = (now - dt.timedelta(hours=ago)).isoformat()
    subprocess.run(["git", "-C", repo, *args], check=True, env={**env, "GIT_AUTHOR_DATE": when, "GIT_COMMITTER_DATE": when}, stdout=subprocess.DEVNULL)


node = lambda **s: json.dumps({"private": True, "scripts": s}, indent=2) + "\n"
# name: files, commits (hours ago, message), branch, commits not pushed, a file left uncommitted
PROJECTS = {
    "storefront": ({"package.json": node(dev="node server.mjs", build="next build", lint="eslint .", test="vitest run"),
                    "server.mjs": "import http from 'node:http';\nhttp.createServer((q, r) => r.end('ok')).listen(Number(process.env.PORT ?? 3000), '127.0.0.1');\n",
                    "compose.yaml": "services:\n  db:\n    image: postgres:17\n",
                    "TODO.md": "# To do\n\n- [ ] Show the delivery date in the cart\n- [ ] Add Apple Pay to checkout\n- [x] Fix the size picker\n",
                    "PLAN.md": "# Holiday launch\n\n- [x] New product page\n- [x] Gift cards\n- [ ] Checkout in one step\n- [ ] Order status page\n"},
                   [(70, "Add gift cards"), (26, "New product page"), (3, "Checkout: keep the cart when signing in")], "checkout-one-step", 2, "app/cart.tsx"),
    "recipes-api": ({"Makefile": "dev:\n\tpython3 -m http.server 8000 --bind 127.0.0.1\ntest:\n\tpytest\n", "TODO.md": "# To do\n\n- [ ] Rate limit the search endpoint\n"},
                    [(90, "Search by ingredient"), (28, "Return photos with each recipe")], "main", 1, None),
    "field-notes": ({"package.json": node(dev="astro dev", build="astro build"), "PLAN.md": "# Redesign\n\n- [x] Pick two typefaces\n- [ ] Tag pages\n- [ ] RSS feed\n"},
                    [(120, "Start the redesign"), (50, "Two typefaces")], "main", 0, "src/pages/tags.astro"),
    "weather-widget": ({"package.json": node(dev="vite", test="vitest run")}, [(200, "Show the hourly forecast")], "main", 0, None),
    "invoice-bot": ({"justfile": "run:\n    python3 bot.py\n", "bot.py": "print('invoices')\n"}, [(300, "Read invoices from a folder"), (160, "Match payments to invoices")], "match-payments", 1, None),
    "portfolio": ({"package.json": node(dev="next dev", build="next build")}, [(400, "Add two case studies")], "main", 0, None),
}
code = f"{home}/Code"
for name, (files, commits, branch, ahead, loose) in PROJECTS.items():
    repo, remote = f"{code}/{name}", f"{home}/.remotes/{name}.git"
    os.makedirs(repo)
    subprocess.run(["git", "init", "-q", "--bare", "-b", "main", remote], check=True, env=env)
    subprocess.run(["git", "init", "-q", "-b", "main", repo], check=True, env=env)
    git(repo, "remote", "add", "origin", remote)
    for path, text in files.items():
        write(f"{repo}/{path}", text)
    write(f"{repo}/README.md", f"# {name}\n")
    git(repo, "add", "-A")
    git(repo, "commit", "-qm", "Start", ago=commits[0][0] + 24)
    git(repo, "push", "-qu", "origin", "main")
    if branch != "main":
        git(repo, "switch", "-qc", branch)
        git(repo, "push", "-qu", "origin", branch)
    for i, (ago, message) in enumerate(commits):
        write(f"{repo}/notes/{i}.md", message + "\n")
        git(repo, "add", "-A")
        git(repo, "commit", "-qm", message, ago=ago)
        if len(commits) - i > ahead:
            git(repo, "push", "-q")
    if loose:
        write(f"{repo}/{loose}", "// in progress\n")

SESSIONS = [  # project, branch, hours ago, minutes, title, what was asked, what was answered
    ("storefront", "checkout-one-step", 0.4, 38, "One-step checkout", ["Put address, delivery and payment on one page", "Keep the cart when someone signs in halfway"], "The three steps are one page now and the cart is kept. Tests pass."),
    ("recipes-api", "main", 5, 22, "Photos in recipe answers", ["Return the photos with each recipe"], "Each recipe now returns its photos, largest first."),
    ("field-notes", "main", 27, 51, "Tag pages", ["Make a page for every tag", "Sort the posts by date"], "Every tag has a page, newest post first."),
    ("storefront", "main", 30, 64, "New product page", ["Rebuild the product page from the new design"], "The new product page is in, with the size picker fixed."),
    ("invoice-bot", "match-payments", 52, 17, "Match payments", ["Match each payment to its invoice by amount and date"], "Payments are matched. Two need a person to look."),
]
stamp = lambda t: t.strftime("%Y-%m-%dT%H:%M:%S.000Z")
history = []
for n, (project, branch, ago, minutes, title, asks, answer) in enumerate(SESSIONS):
    sid, cwd = str(uuid.uuid5(uuid.NAMESPACE_URL, title)), f"{code}/{project}"
    at, lines = now - dt.timedelta(hours=ago, minutes=minutes), []
    step = dt.timedelta(minutes=minutes / (len(asks) * 2))
    base = {"isSidechain": False, "cwd": cwd, "gitBranch": branch, "version": "2.4.1", "entrypoint": "cli", "sessionId": sid}
    for i, ask in enumerate(asks):
        lines.append({**base, "type": "user", "message": {"role": "user", "content": ask}, "timestamp": stamp(at)})
        history.append({"display": ask, "pastedContents": {}, "timestamp": int(at.timestamp() * 1000), "project": cwd, "sessionId": sid})
        at += step
        text = answer if i == len(asks) - 1 else "Reading the code first."
        lines.append({**base, "type": "assistant", "timestamp": stamp(at), "message": {
            "id": f"msg_{n}_{i}", "model": "claude-sonnet-4-5", "role": "assistant", "stop_reason": "end_turn", "content": [{"type": "text", "text": text}],
            "usage": {"input_tokens": 900 + 700 * n, "cache_creation_input_tokens": 60000 + 9000 * n, "cache_read_input_tokens": 900000 + 210000 * i, "output_tokens": 9000 + 2100 * i}}})
        at += step
    lines.append({"type": "ai-title", "aiTitle": title, "sessionId": sid})
    folder = cwd.replace("/", "-").replace(".", "-")
    write(f"{home}/.claude/projects/{folder}/{sid}.jsonl", "".join(json.dumps(l) + "\n" for l in lines))
write(f"{home}/.claude/history.jsonl", "".join(json.dumps(h) + "\n" for h in sorted(history, key=lambda h: h["timestamp"])))
write(f"{home}/Library/Application Support/MacBolt/settings.json", json.dumps({"repoRoots": [code], "scanDepth": 2, "monthlyBudgetUsd": 50}) + "\n")
print(home)
