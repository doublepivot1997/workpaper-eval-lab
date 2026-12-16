"""Builds design/agent-explained.html. Every figure on the page is checked against saved runs first."""
import json,html,subprocess,os
R=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))+'/'
TS='''import fs from "node:fs";import {runTool} from "%ssrc/agent/tools";import {HARD_CASES} from "%ssrc/cases/hard";import {toAgentInput} from "%ssrc/types";import {runControls} from "%ssrc/checks/controls";
const rows=(d:string)=>JSON.parse(fs.readFileSync("%sruns/claude-opus-5-5/"+d+"/results.json","utf8"));
const c=HARD_CASES.find(x=>x.id==="hard-payout-02")!,i=toAgentInput(c),r=rows("2026-12-15T16-48-19").find((x:any)=>x.caseId===c.id&&x.attempt===1),bad=rows("2026-12-15T16-37-07").concat(rows("2026-12-15T16-52-32")).find((x:any)=>x.caseId===c.id&&x.result.outcome==="silent_error");
console.log(JSON.stringify({input:i,run:r,tools:r.toolCalls.map((t:any)=>JSON.parse(runTool(i,t.name,t.input).content)),bad:runControls(i,bad.output),ask:rows("2026-12-15T16-48-19").find((x:any)=>x.caseId==="hard-prepaid-07"),flag:rows("2026-12-15T16-48-19").find((x:any)=>x.caseId==="hard-payout-08")}))'''.replace('%s',R)
tmp=R+'design/.tmp-explain.ts'; open(tmp,'w').write(TS)
try: D=json.loads(subprocess.run([R+'node_modules/.bin/tsx',tmp],capture_output=True,text=True,check=True).stdout)
finally: os.remove(tmp)
m=lambda c:f'{abs(c)/100:,.2f}'
run,out,t=D['run'],D['run']['output'],D['tools']
assert run['seconds']==21.3 and run['result']['outcome']=='correct' and all(k['pass'] for k in run['controls']) and len(run['controls'])==7
assert len(t)==4 and t[0]['all']['rows']==299 and len(t[0]['groups'])==21 and m(t[0]['all']['total_cents']['net'])=='133,667.22'
kinds={g['reporting_category']:g for g in t[1]['groups']}; assert {k:v['rows'] for k,v in kinds.items()}=={'charge':294,'refund':3,'dispute':2}
assert m(kinds['dispute']['total_cents']['gross'])=='492.35' and m(t[1]['all']['total_cents']['fee'])=='4,155.26'
assert t[2]['all']['rows']==21 and m(t[2]['all']['total_cents']['amount'])=='133,790.45'
assert t[3][1]['result']==t[3][2]['result']==12840828; sums=len(t[3])
assert [(l['account'],m(l['debit'] or l['credit'])) for l in out['entry']['lines']]==[('1010','133,790.45'),('6200','4,155.26'),('6250','492.35'),('1250','138,438.06')]
assert "I didn't recompute every row separately" in out['explanation']
fails=[k['detail'] for k in D['bad'] if not k['pass']]; assert len(fails)==2 and '$26.01' in fails[0] and '$860.50' in fails[1],fails
assert D['ask']['result']['outcome']==D['flag']['result']['outcome']=='correct' and '5,346.00' in D['ask']['output']['question'] and '25.00' in D['flag']['output']['flag_reason']
S=[r for r in json.load(open(R+'runs/speed/2026-12-15T16-55-56/speed.json'))['rows'] if r['caseId']=='hard-payout-02' and r['arm']=='high'][0]; assert round(S['costUsd'],2)==.08
e=html.escape
def raw(label,text): return f'<details class="raw"><summary>{e(label)}</summary><pre tabindex="0">{e(text.strip())}</pre></details>'
docs=D['input']['documents']; P=open(R+'design/agent-explained.template.html').read()
for k,v in {'FILES':raw('Open the payout report (299 rows)',docs[0]['content'])+raw('Open the bank statement',docs[1]['content'])+raw("Open last month's unfinished payouts",docs[2]['content'])+raw('Open the written rules',D['input']['sop']),
 'EXPLANATION':raw("Read the agent's full explanation",out['explanation'])+raw('See the lines it quoted as proof','\n\n'.join(x['document']+'\n'+x['quote'] for x in out['evidence'])),
 'ASK':raw("Read the agent's full question",D['ask']['output']['question']),'FLAG':raw("Read the agent's full flag",D['flag']['output']['flag_reason']),'SUMS':str(sums)}.items():
    assert '%%'+k+'%%' in P,k; P=P.replace('%%'+k+'%%',v)
assert '%%' not in P
open(R+'design/agent-explained.html','w').write(P); print('all figures match;',sums,'sums;',len(P),'characters')
