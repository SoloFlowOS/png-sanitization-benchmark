# Contributor guidance

Keep this repository focused on reproducible PNG engineering for developers and SME teams.
Use deterministic synthetic data only. Keep local paths, personal identifiers, credentials and private dependencies out of all tracked files.

Run `npm run benchmark` and `npm test` after changes. Commit regenerated fixtures and reports together. Do not hand-edit measured values. Preserve the independent file audit and negative controls. Explain any change to metrics or thresholds.

Keep the limits in README explicit. Never infer detector performance or compliance from chunk or fidelity checks. Use the full SoloFlowOS name.
