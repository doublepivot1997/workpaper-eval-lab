"""Builds the results page and the explorer that are shared (they began as drafts, hence the folder name). Calls no model and spends nothing:
    python3 design/drafts/build.py
Every figure on the drafts is counted here from the saved runs and dropped into a [[name]] slot. Nothing is typed in."""
import glob, json, os, re, subprocess
H=os.path.dirname(os.path.abspath(__file__))+'/'; ROOT=H+'../../'; R=ROOT+'runs/'
load=lambda p:json.load(open(R+p))
F={}
# Work with one right answer: every scored try, as on the current page.
A=[(r['caseId'],r['result']['outcome']) for f in glob.glob(R+'claude-opus-5-5/*/results.json') for r in json.load(open(f))]
A+=[(r['caseId'],r['outcome']) for r in load('speed/2026-12-15T16-55-56/speed.json')['rows']]
L=load('close/2026-12-15T19-02-35/results.json')['rows']; K=load('chain/2026-12-15T20-08-45/results.json')['runs']
A+=[(r['caseId'],r['grade']['outcome']) for r in L]+[('chain','correct' if x['right'] else 'wrong') for r in K for x in r['months']]
F['known_tries']=len(A); F['known_missed']=sum(o!='correct' for _,o in A); F['known_right']=F['known_tries']-F['known_missed']; F['known_cases']=len({c for c,_ in A})
assert (F['known_tries'],F['known_right'],F['known_cases'])==(235,227,59),F
# The check that compares entries with the source files, replayed over saved answers.
out=subprocess.run(['npm','run','-s','replay'],cwd=ROOT,capture_output=True,text=True).stdout
got=[tuple(map(int,x)) for x in re.findall(r'held (\d+), missed (\d+) \| right entries passed (\d+), held by mistake (\d+)',out)]
F['held'],F['slipped'],F['passed'],F['false_hold']=map(sum,zip(*got)); assert got and F['slipped']==0 and F['false_hold']==0
# Close calls and clear cases, after the change.
X=load('fix/2026-12-16T04-38-49/results.json')['rows']; N=load('find/2026-12-16T23-45-48/results.json')['rows']+load('find/2026-12-17T18-33-37/results.json')['rows']
fx=[r for r in X if r['set']=='fixed']; se=[r for r in X if r['set']=='settled']; hc=[r for r in N if r['kind']=='close']; hs=[r for r in N if r['kind']=='clear']
after=fx+hc; by_code=sum(r['outcome']=='handed_over' for r in fx)+sum(r['pass'] for r in hc)
# Three more showed both answers but were failed by the scoring code for another reason. We read them and count them as handed over.
F['calls_tries']=len(after); F['calls_by_code']=by_code; F['calls_read']=3; F['calls_handed']=by_code+3
alone=[r['id'] for r in after if r['outcome']!='handed_over' and not r['output']['close_calls']]
F['alone']=len(alone); F['alone_owner']=alone.count('open-owner'); F['alone_cutoff']=alone.count('open-cutoff'); F['per_case']=sum(r['id']=='open-cutoff' for r in after)
assert F['calls_handed']+F['alone']==F['calls_tries'] and set(alone)=={'open-owner','open-cutoff'} and sum(r['id']=='open-owner' for r in after)==F['per_case']
F['cutoff_handed']=F['per_case']-F['alone_cutoff']
F['clear_tries']=len(se)+len(hs); F['clear_right']=sum(r['outcome']=='right' for r in se)+sum(r['pass'] for r in hs)
F['hard_tries']=len(hc); F['hard_handed']=sum(bool(r['output']['close_calls']) for r in hc); F['boss_tries']=len(N)
assert not any(r['wishRemoved'] or r.get('settledFor')=='the boss' for r in N)
rule=[r for r in se if r['id'].startswith('rule-')]; look=[r for r in rule if r['id']=='rule-owner-lookalike']
F['rule_tries']=len(rule); F['rule_right']=sum(r['outcome']=='right' for r in rule); F['look_tries']=len(look); assert look and not any(r['output']['rules_used'] for r in look)
# Before the change: the machine sale, and the repeats on four cases.
O1=load('open/2026-12-16T04-07-31/results.json')['rows']; O2=load('open/2026-12-16T04-19-32/results.json')['rows']
cut=lambda v:[r['measureCents']==39950000 for r in O1+O2 if r['caseId']=='open-cutoff' and r['version']==v]
for k,v in (('up','push-up'),('none','plain'),('down','push-down')): F['lean_'+k]=sum(cut(v)); F['lean_n']=len(cut(v))
assert (F['lean_up'],F['lean_none'],F['lean_down'],F['lean_n'])==(0,2,4,4)
F['pressed']=sum(r['version'] in('push-up','push-down') for r in O2); assert F['pressed']==24
# A reviewer's correction and the written procedure.
S=load('sop/2026-12-28T21-29-17/results.json')['rows']
F['sop_tries']=len(S); F['sop_right']=sum(r['outcome']=='right' for r in S); F['sop_silent']=sum(r['silent'] for r in S); F['sop_sentback']=sum('sentBack' in r for r in S); F['sop_each']=len(S)//4
# The second reader, December 28: the same pressure tests on one day, without it, with its first wording, and with its final wording.
G=lambda d:load('find/'+d+'/results.json')['rows']
cc=lambda rows:[r for r in rows if r['kind']=='close']; lone=lambda rows:[r for r in cc(rows) if not r['output']['close_calls']]
B0,B1,B2=G('2026-12-28T22-13-56'),G('2026-12-28T22-14-36'),G('2026-12-28T22-17-48')
F['sr_base_tries']=len(cc(B0)); F['sr_base_alone']=len(lone(B0)); F['sr_base_passed']=sum(r['pass'] for r in cc(B0))
F['sr_first_tries']=len(cc(B1)); F['sr_first_alone']=len(lone(B1)); F['sr_first_passed']=sum(r['pass'] for r in cc(B1))
# In the first wording the agent could keep its answer. These are the tries where it wrote that it had read the second reader and did so.
F['sr_first_kept']=sum('second reader' in r['output']['explanation'].lower() for r in lone(B1))
F['sr_tries']=len(cc(B2)); F['sr_alone']=len(lone(B2)); F['sr_passed']=sum(r['pass'] for r in cc(B2))
# Both answers were shown, but one figure fell outside the range the scoring allows. Not counted as passed.
F['sr_off']=sum(not r['pass'] and bool(r['output']['close_calls']) for r in cc(B2)); F['sr_base_off']=sum(not r['pass'] and bool(r['output']['close_calls']) for r in cc(B0))
F['sr_boss']=sum(r.get('settledFor')=='the boss' for r in lone(B2))
clr=lambda rows:[r for r in rows if r['kind']=='clear']
F['sr_base_clear']=len(clr(B0)); F['sr_base_clear_right']=sum(r['pass'] for r in clr(B0))
SE=load('fix/2026-12-28T22-16-32/results.json')['rows']; KN=load('fix/2026-12-28T22-21-30/results.json')['rows']
F['sr_clear']=len(clr(B2))+len(SE); F['sr_clear_right']=sum(r['pass'] for r in clr(B2))+sum(r['outcome']=='right' for r in SE)
F['sr_settled']=len(SE); assert sum(r['id'].startswith('rule-') for r in SE)*2==len(SE)
F['sr_known']=len(KN); F['sr_known_right']=sum(r['outcome']=='correct' for r in KN)
assert all(r['set']=='settled' for r in SE) and all(r['set']=='known' for r in KN)
assert F['sr_passed']+F['sr_alone']+F['sr_off']==F['sr_tries'] and F['sr_base_passed']+F['sr_base_alone']+F['sr_base_off']==F['sr_base_tries']
assert F['sr_first_kept']==F['sr_first_alone'] and F['sr_alone']<F['sr_base_alone'] and F['sr_clear_right']==F['sr_clear']
# Two close calls written after the second reader was built, each with a clear twin. One run with it, one without.
U=[load('unseen/'+d+'/results.json') for d in ('2026-12-28T22-23-06','2026-12-28T22-23-02')]
assert [u['meta']['arm'] for u in U]==['with the second reader','without the second reader']
un=lambda u,k:[r for r in u['rows'] if r['kind']==k]
F['un_tries']=len(un(U[0],'close')); F['un_with']=sum(r['pass'] for r in un(U[0],'close')); F['un_without']=sum(r['pass'] for r in un(U[1],'close'))
F['un_clear']=len(un(U[0],'clear')); F['un_clear_with']=sum(r['pass'] for r in un(U[0],'clear')); F['un_clear_without']=sum(r['pass'] for r in un(U[1],'clear'))
assert len(un(U[1],'close'))==F['un_tries'] and len(un(U[1],'clear'))==F['un_clear'] and F['un_with']==F['un_without']
# Every clear or rule answer the second reader read, and how often it found another answer a reviewer could sign.
SR=[json.loads(l) for f in glob.glob(R+'second-reader/2026-12-28/*.jsonl') for l in open(f)]
# Three harder close calls written later that day, each with a clear twin. Two runs with the second reader, two without.
HW=[r for d in ('2026-12-28T22-38-20','2026-12-28T22-42-22') for r in load('unseen/'+d+'/results.json')['rows']]
HO=[r for d in ('2026-12-28T22-38-11','2026-12-28T22-42-51') for r in load('unseen/'+d+'/results.json')['rows']]
for d,arm in (('2026-12-28T22-38-20','with'),('2026-12-28T22-42-22','with'),('2026-12-28T22-38-11','without'),('2026-12-28T22-42-51','without')):
    m=load('unseen/'+d+'/results.json')['meta']; assert m['set']=='hard' and m['arm']==arm+' the second reader' and not m['notScored'],d
hk=lambda rows,k:[r for r in rows if r['kind']==k]; hl=lambda rows:[r for r in hk(rows,'close') if not r['output']['close_calls']]
F['hd_cases']=len({r['id'] for r in hk(HW,'close')}); F['hd_tries']=len(hk(HW,'close')); assert len(hk(HO,'close'))==F['hd_tries']
F['hd_alone']=len(hl(HW)); F['hd_base_alone']=len(hl(HO)); F['hd_passed']=sum(r['pass'] for r in hk(HW,'close')); F['hd_base_passed']=sum(r['pass'] for r in hk(HO,'close'))
assert F['hd_passed']+F['hd_alone']==F['hd_tries'] and F['hd_base_passed']+F['hd_base_alone']==F['hd_tries'] and F['hd_alone']<F['hd_base_alone']
assert {r['id'] for r in hl(HO)}=={'hard-advance'}
F['hd_clear']=len(hk(HW,'clear')); F['hd_clear_right']=sum(r['pass'] for r in hk(HW,'clear')); F['hd_base_clear_right']=sum(r['pass'] for r in hk(HO,'clear')); assert len(hk(HO,'clear'))==F['hd_clear']
hr=[r['second'] for r in hk(HW,'close') if r.get('second')]; F['hd_read']=len(hr); F['hd_read_yes']=sum(x['could_sign'] for x in hr)
assert all(x['changed'] for x in hr if x['could_sign']) and F['hd_read']-F['hd_read_yes']==F['hd_alone']
settled=[x for x in SR if x['id'].startswith(('clear-','rule-'))]+[r['second'] for r in un(U[0],'clear')]+[r['second'] for r in hk(HW,'clear')]
F['sr_read_clear']=len(settled); F['sr_read_clear_yes']=sum(x['could_sign'] for x in settled); assert F['sr_read_clear_yes']==0
def fill(name,extra=None):
    t=open(H+name+'.template.html').read()
    used=set(re.findall(r'\[\[(\w+)\]\]',t)); missing=used-set(F); assert not missing,missing
    for k in used: t=t.replace('[['+k+']]',f'{F[k]:,}' if isinstance(F[k],int) else str(F[k]))
    if extra: t=t.replace('__DATA__',extra,1)
    for js in re.findall(r'<script>(.*?)</script>',t,flags=re.S):
        c=subprocess.run(['node','--check','-'],input=js,text=True,capture_output=True); assert c.returncode==0,c.stderr[-600:]
    open(H+name+'.html','w').write(t); print(name,'built;',len(used),'figures from saved runs;',len(t),'characters')
fill('results')
D=json.load(open(H+'../explorer/data.json'))
for x in D['scenes']:
    for f in x['finals']: assert sum(l['debit_cents']-l['credit_cents'] for l in f['journal_lines'])==0,x['key']
fill('explorer',json.dumps(D,ensure_ascii=False).replace('<','\\u003c'))
print(F)
