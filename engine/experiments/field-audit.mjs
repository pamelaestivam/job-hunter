// Field audit (docs/43, rule 5): for every employer a feed run saw fail or answer empty, probe the SAME token on the other hiring systems
// and report boards that moved (current system 0, another answers) or are dark everywhere. Usage: node engine/experiments/field-audit.mjs <dir holding d3-*/health.json style health files>
// Reads only public board APIs, one request at a time with a 300 ms gap. Run on the public runner or a session.
import fs from 'node:fs';
const SP=process.argv[2];
const HEALTH=(n)=>process.argv[3]?process.argv[3].replace('{n}',n):`${SP}/d3-${n}/health.json`;
const reg=[];
for (const f of ['companies','remote-companies','extended-companies']) { const r=JSON.parse(fs.readFileSync(`engine/registry/${f}.json`)); for (const e of (Array.isArray(r)?r:r.companies)) reg.push(e); }
const byId=new Map(reg.map(e=>[e.id,e]));
const bad=new Set();
for (const n of ['bay','remote','ext']) {
  const h=JSON.parse(fs.readFileSync(HEALTH(n)));
  for (const f of (h.failures||[])) bad.add(f.company||f.id||f);
  for (const c of (h.companies_empty||[])) bad.add(c.company||c.id||c);
}
const probes={
  greenhouse:t=>`https://boards-api.greenhouse.io/v1/boards/${t}/jobs`,
  ashby:t=>`https://api.ashbyhq.com/posting-api/job-board/${t}`,
  lever:t=>`https://api.lever.co/v0/postings/${t}?mode=json`,
};
const count=async(ats,t)=>{try{const r=await fetch(probes[ats](t),{signal:AbortSignal.timeout(15000)});if(!r.ok)return 0;const j=await r.json();return (j.jobs||j||[]).length||0}catch{return 0}};
const out=[];
for (const id of bad) { const e=byId.get(id); if(!e||!probes[e.ats]) continue;
  const cur=await count(e.ats,e.token);
  const alts=[];
  for (const a of Object.keys(probes)) { if(a===e.ats) continue; const n=await count(a,e.token); if(n>0) alts.push(`${a}:${n}`); await new Promise(r=>setTimeout(r,300)); }
  out.push({id,ats:e.ats,token:e.token,cur,alts});
}
console.log('checked',out.length);
for (const o of out) if (o.alts.length && o.cur===0) console.log('MOVED?',o.id,o.ats,o.token,'now 0; others',o.alts.join(','));
for (const o of out) if (o.cur===0 && !o.alts.length) console.log('DEAD?',o.id,o.ats,o.token);
