import { createClient } from "@supabase/supabase-js";
import * as fs from "fs";
import * as path from "path";
import { normalizeTeamName } from "../src/lib/football/team-normalizer";

const env: Record<string,string> = {};
fs.readFileSync(path.join(__dirname,"..",".env.local"),"utf8").split("\n").forEach(l=>{
  if(l.startsWith("#")||!l.includes("="))return;const i=l.indexOf("=");
  env[l.substring(0,i).trim()]=l.substring(i+1).trim().replace(/^"|"$/g,"");
});
const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!);

function keyScore(a:string,b:string){
  const ka=normalizeTeamName(a)||a, kb=normalizeTeamName(b)||b;
  if(ka===kb)return 1;
  const at=new Set(ka.split(" ").filter(Boolean)), bt=new Set(kb.split(" ").filter(Boolean));
  let inter=0; for(const t of at) if(bt.has(t)) inter++;
  const union=at.size+bt.size-inter;
  const jac=union?inter/union:0;
  const cont=(ka.includes(kb)||kb.includes(ka))?0.4:0;
  return Math.min(1,jac+cont);
}
(async()=>{
  const {data:aliases}=await sb.from("team_aliases").select("alias,canonical_name,source");
  const {data:teams}=await sb.from("teams").select("canonical_name");
  const canon=new Set((teams||[]).map(t=>t.canonical_name.toLowerCase()));
  const bad:string[]=[];
  for(const a of aliases||[]){
    const score=keyScore(a.alias,a.canonical_name);
    const canonExists=canon.has(a.canonical_name.toLowerCase());
    if(score<0.6||!canonExists) bad.push(`${a.alias} -> ${a.canonical_name} score=${score.toFixed(2)} canonExists=${canonExists} src=${a.source}`);
  }
  console.log("SUSPICIOUS ALIASES ("+bad.length+"):");
  bad.forEach(b=>console.log(" ",b));
})();
