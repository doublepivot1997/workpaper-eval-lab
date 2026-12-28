"""Builds the contents page: python3 design/contents.build.py. Stops if a linked file is missing from the repository."""
import os, subprocess
from html import escape
H=os.path.dirname(os.path.abspath(__file__))+'/'; R=H+'../'
A='https://claude.ai/artifact/'; G='https://github.com/doublepivot1997/workpaper-eval-lab'; X=A+'SapTWjAsPM4qsUsJdbgehh'
tracked=subprocess.run(['git','ls-files'],cwd=R,capture_output=True,text=True,check=True).stdout.split('\n')
def gh(p):
    folder=p.endswith('/'); assert any(f.startswith(p) if folder else f==p for f in tracked),p
    return f"{G}/{'tree' if folder else 'blob'}/main/{p.rstrip('/')}"
# Title, link, what it is, when it was last changed, and links to its parts.
S=[('Start here','',[
  ('Results page',A+'LH5oHmvmCSVnBBBoba7bQK','A 60-second read: what was tested, the results, the failure that mattered and what changed, and where the agent still fails.','December 28',[]),
  ('Agent explorer',X,'Follow one workpaper through the six steps of the agent. Each step shows what went in and came out, how that step is tested, and the result.','December 28',[])]),
 ('Documents','These are on GitHub. If a link doesn’t open for you, send me your GitHub username and I’ll add you.',[
  ('Findings',gh('docs/findings.md'),'Every test result, what it supports and what it doesn’t.','December 28',[]),
  ('How the agent keeps being tested',gh('docs/eval-loops.md'),'Four repeatable checks: catch anything that breaks, check the AI scorer, look for new failures, and test fixes.','December 17',[]),
  ('Accounting background',gh('docs/domain-context.md'),'The month-end work behind the cases, why it’s hard, and the public sources behind them.','December 15',[]),
  ('Guide to the code',gh('README.md'),'How the cases and scoring work, and how to run the tests.','December 28',[]),
  ('Instructions for Claude',gh('CLAUDE.md'),'The rules Claude, the AI model that wrote most of the code, follows on this project.','December 28',[])]),
 ('Cases, results and code','Also on GitHub.',[
  ('Test cases',gh('cases/'),'46 routine and harder cases as readable files. Every company and figure is made up.','',[]),
  ('Judgment calls',gh('src/open/cases.ts'),'The first cases where the documentation supports two accounting treatments, written as code.','',[]),
  ('Saved results',gh('runs/'),'The agent’s answers from each test run, including the mistakes.','',[]),
  ('All the code',G,'The full repository.','',[])]),
 ('Earlier work','Kept for the record. These describe the project before the latest changes, so some details and numbers are out of date.',[
  ('Earlier results page',A+'HRgAKmCWpWVDC8NRJm8SoT','The results page as it stood on December 17, before the challenge review and the three newer cases.','December 17',[]),
  ('How the accounting agent works',A+'CvYBj6FZtuQ9QWpe5Wm2kK','A step-by-step diagram of the original agent, using one month of card payments.','December 15',[]),
  ('What the runs taught us',A+'GRhQL5zN7gbJ5MQrET1q1t','Lessons from the first test runs.','December 15',[]),
  ('Program vision',A+'4RXHPnfNjQWB6tXgEKmA6a','The original plan for the project.','December 15',[])])]
a=lambda t,u:f'<a href="{escape(u)}" target="_blank" rel="noopener">{escape(t)}</a>'
def item(t,u,d,w,parts):
    p='<ul class="parts">'+''.join(f'<li>{a(*x)}</li>' for x in parts)+'</ul>' if parts else ''
    return f'<li><h3>{a(t,u)}</h3><div><p>{escape(d)}</p>{p}</div><p class="when">{w}</p></li>'
body=''.join(f'<section><div class="top"><h2>{escape(h)}</h2>'+(f'<p>{escape(n)}</p>' if n else '')+f'</div><ul class="rows">{"".join(item(*x) for x in it)}</ul></section>\n' for h,n,it in S)
open(H+'contents.html','w').write('''<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Workpaper Eval Lab contents</title>
<meta name="claude:search" content="A table of contents for Workpaper Eval Lab, a project that tests an AI accounting agent. It links to the results page, the interactive agent explorer, the documents, test cases, saved results and code, and earlier work. Plain white page with grouped rows of links. Also: index, project hub, list of links.">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Source+Sans+3:wght@400;700&display=swap">
<style>
/* A plain index: one row per link, with its name, what it is and when it last changed. Same type and ink as the explorer. Bold is a name. */
:root{color-scheme:light;--paper:#FFFFFF;--ink:#17211B;--soft:#55625A;--rule:#CBD3CD;--focus:#2A5DB0;--font:'Source Sans 3','Helvetica Neue',Arial,sans-serif}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:18px/1.5 var(--font)}
h1,h2,h3,p,ul{margin:0}ul{padding:0;list-style:none}
h1,h2,h3{text-wrap:balance;line-height:1.25}
h1{font-size:36px;letter-spacing:-.015em}h2{font-size:25px;letter-spacing:-.01em}h3{font-size:18px}
main{max-width:960px;margin:0 auto;padding:44px 28px 72px;display:flex;flex-direction:column;gap:46px}
header{display:flex;flex-direction:column;gap:12px}header p{max-width:66ch}
section{display:flex;flex-direction:column;gap:14px}
.top{display:flex;flex-direction:column;gap:4px}.top p{color:var(--soft);max-width:66ch}
.rows{border-top:1px solid var(--ink)}
.rows>li{display:grid;grid-template-columns:250px minmax(0,1fr) 112px;gap:6px 28px;padding:15px 0;border-bottom:1px solid var(--rule);align-items:baseline}
.when{color:var(--soft);font-size:16px;text-align:right}
.parts{display:flex;flex-wrap:wrap;gap:4px 20px;margin-top:8px;font-size:16px}
a{color:var(--ink);text-underline-offset:3px;text-decoration-thickness:1px}a:hover{text-decoration-thickness:2px}
a:focus-visible{outline:3px solid var(--focus);outline-offset:3px}
@media (max-width:720px){main{padding:28px 18px 56px;gap:38px}h1{font-size:30px}.rows>li{grid-template-columns:minmax(0,1fr)}.when{text-align:left}.when:empty{display:none}}
</style>
</head>
<body>
<main>
<header>
<h1>Workpaper Eval Lab</h1>
<p>I built an AI agent that prepares month-end workpapers and journal entries, then tested when a reviewer can trust its work. This page links to everything in the project. If you only open one thing, open the results page.</p>
</header>
'''+body+'''</main>
</body>
</html>
''')
print('contents page built;',sum(len(it) for _,_,it in S),'entries')
