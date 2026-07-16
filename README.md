# OA Carbon Footprint — Measurement Pipeline

Code used to measure the estimated carbon footprint of open access (OA) infrastructure websites for the study *"Measuring the Carbon Footprint of Open Access Infrastructure: An Empirical Study of Repository, Journal, Preprint, and Identifier Service Websites."*

It uses **Playwright** for page-load measurement and **CO2.js** (Sustainable Web Design Model v4) for emissions estimation, against a stratified sample of 100 OA infrastructure URLs (repositories, journals, preprint servers, identifier/discovery services) plus 15 paywalled-journal comparators.

## What it does

For each URL in `urls.txt`:

1. Loads the page in a headless Chromium browser via Playwright, with a fixed research-crawler user-agent, cache disabled, and cookies cleared between attempts.
2. Records total bytes transferred and a per-resource-type breakdown (HTML, CSS, JS, images, fonts, video, other), and counts first-party vs. third-party requests.
3. Repeats each URL 3 times and selects the attempt closest to the median total byte count as the representative measurement, with a 90-second load timeout and a 2-second polite delay between sites.
4. Checks whether the host is verified green by the Green Web Foundation.
5. Estimates per-visit grams CO2e using CO2.js, with SWDM v4 as the primary model and SWDM v3 computed as a sensitivity comparator.

Results are written to `results.csv` (one row per URL) and `results.json` (full nested data).

## Requirements

- Node.js ≥ 20
- ~500 MB free disk for Playwright's bundled Chromium
- Internet access (the script makes live requests to each target URL and one Green Web Foundation API call per host)

## Setup

```bash
git clone https://github.com/<your-username>/<your-repo-name>.git
cd oa_carbon_prototype

npm install
npx playwright install chromium

node measure.js
```

## Files

- **`measure.js`** — the production measurement script used to collect the study's data (100-site run, 12 May 2026).
- **`urls.txt`** — the stratified sample: 25 institutional repositories, 25 OA journal landing pages, 20 preprint servers, 15 identifier/discovery services, and 15 paywalled comparators. Format: `<category>,<url>` per line; lines starting with `#` are comments.
- **`results.csv`** / **`results.json`** — the raw output of the study run referenced in the paper.
- **`dryrun.js`** — a mocked version of the pipeline (fake Playwright/CO2.js) for environments where the real dependencies can't be installed; useful for sanity-checking the data flow without network access. On a real machine, just run `measure.js`.
- **`measure_v1_original.js`** — an earlier draft of the measurement script, kept for reference; superseded by `measure.js`.

## Output columns

`category`, `url`, `host`, `timestamp_utc`, `n_successful_attempts`, `bytes_total_median`, `bytes_total_chosen`, `bytes_html`, `bytes_css`, `bytes_js`, `bytes_image`, `bytes_font`, `bytes_video`, `bytes_other`, `third_party_requests`, `is_green_host`, `green_check_error`, `g_co2e_per_visit_v4`, `g_co2e_per_visit_v3`, `swd_rating_v4`, `first_attempt_error`.

## Validity criteria

A measurement is treated as valid for analysis if it has **≥3 successful attempts** and a **page weight ≥10 KB**. Sites that fail this threshold are either network failures (DNS/SSL/connection errors, recorded with the underlying Playwright error in `first_attempt_error`) or return implausibly small payloads (a pattern consistent with bot-detection challenge pages). In the study's 100-site run, 86 sites met this validity criterion.

## Citing

If this code contributes to your own work, please cite:

- Green Web Foundation (2025). *CO2.js* [Software]. https://github.com/thegreenwebfoundation/co2.js
- Sustainable Web Design Community Group (2024). *Sustainable Web Design Model v4*. https://sustainablewebdesign.org/

And the paper itself:

> Verma, S. (2026). *Measuring the carbon footprint of open access infrastructure: An empirical study of repository, journal, preprint, and identifier service websites* [Manuscript in preparation].

## Data availability

The full dataset is also archived separately with a citable DOI on Zenodo: `[Zenodo dataset DOI]`.
This code is archived and citable via Zenodo: `[Zenodo code DOI]`.
Study materials (sampling frame, hypotheses, analysis plan) are openly available on OSF: `[OSF link]`.

## License

Apache-2.0 (same as CO2.js itself).
