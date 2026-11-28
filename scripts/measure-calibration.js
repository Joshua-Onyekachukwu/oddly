const fs = require("fs");
const path = require("path");
const recs = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../data/eval/replay-1x2-records.json"), "utf8")
).records;
const resIdx = { H: 0, D: 1, A: 2 };

function buckets(arr, lo = 0.3, hi = 1.001, w = 0.05) {
  const out = [];
  for (let b = lo; b < hi; b += w) {
    const s = arr.filter((x) => x.p >= b && x.p < b + w);
    if (s.length >= 30)
      out.push({ mid: b + w / 2, n: s.length, wr: s.filter((x) => x.hit).length / s.length });
  }
  return out;
}
function show(name, arr) {
  console.log("==", name);
  for (const b of buckets(arr))
    console.log("  p~" + b.mid.toFixed(2), "->", (b.wr * 100).toFixed(1) + "%", "n=" + b.n);
}

show(
  "1x2 pooled",
  recs.flatMap((r) => [0, 1, 2].map((i) => ({ p: r.fin[i], hit: resIdx[r.res] === i })))
);
const dcDefs = [
  ["1x", (r) => r.fin[0] + r.fin[1], (r) => r.res !== "A"],
  ["x2", (r) => r.fin[1] + r.fin[2], (r) => r.res !== "H"],
  ["12", (r) => r.fin[0] + r.fin[2], (r) => r.res !== "D"],
];
for (const [n, pf, hf] of dcDefs) show("dc_" + n, recs.map((r) => ({ p: pf(r), hit: hf(r) })));
for (const [n, i] of [
  ["home", 0],
  ["away", 2],
])
  show(
    "dnb_" + n,
    recs.filter((r) => r.res !== "D").map((r) => ({ p: r.fin[i], hit: resIdx[r.res] === i }))
  );
show("btts_yes", recs.map((r) => ({ p: r.bttsY, hit: r.hs > 0 && r.as > 0 })));
show("btts_no", recs.map((r) => ({ p: 1 - r.bttsY, hit: !(r.hs > 0 && r.as > 0) })));
show("ou_over", recs.map((r) => ({ p: r.o25, hit: r.hs + r.as > 2.5 })));
show("ou_under", recs.map((r) => ({ p: 1 - r.o25, hit: !(r.hs + r.as > 2.5) })));
