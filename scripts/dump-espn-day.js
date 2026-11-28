// Dump ESPN fixtures for league+date combos passed as args: node dump-espn-day.js slug=dates
const SLUGS={eng1:"eng.1",esp1:"esp.1",ger1:"ger.1",ita1:"ita.1",fra1:"fra.1",ned1:"ned.1",por1:"por.1",bra1:"bra.1",usa1:"usa.1",ucl:"uefa.champions"};
async function get(u){for(let i=0;i<3;i++){try{const r=await fetch(u);return await r.json();}catch(e){await new Promise(r=>setTimeout(r,1500));}}return null;}
(async()=>{
for(const arg of process.argv.slice(2)){
 const[slug,dates]=arg.split("=");
 for(const d of dates.split(",")){
  const j=await get(`https://site.api.espn.com/apis/site/v2/sports/soccer/${SLUGS[slug]||slug}/scoreboard?dates=${d}`);
  console.log(`--- ${slug} ${d} ---`);
  for(const e of j?.events||[]){const c=e.competitions?.[0];if(!c)continue;
   const h=c.competitors?.find(x=>x.homeAway==="home")?.team?.displayName;
   const a=c.competitors?.find(x=>x.homeAway==="away")?.team?.displayName;
   console.log("  ",h,"vs",a);}
  await new Promise(r=>setTimeout(r,300));
 }
}})();
