# ADR-0061: Public feature labels and evidence rules for the website

- **Status:** Accepted
- **Date:** 2026-12-07
- **Source:** `docs/product/PRODUCT_DISCOVERY.md` sections 2 and 3; ADR-0046.

## Decision
- Every capability on the site carries **Available**, **Experimental** or **Planned**. The home page lists Available only.
- Deviation from the product document: it defines Available as "in a tagged release". No release is tagged yet, so
  Available means implemented, tested and on `main`, and the features page says so. Tighten this at the first tag.
- Benchmark figures are read at build time from committed `benchmarks/reports/*.json`, each with environment and
  "single run". Figures that exist only in a report's Markdown (the Redis leasing script-call counts) are not shown.
- The HTML check rejects unsupported phrases ("production-ready", "enterprise-grade", "battle-tested").
- The dropped request record (ADR-0057) is not listed.
