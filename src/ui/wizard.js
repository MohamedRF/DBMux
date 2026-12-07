/**
 * Connection-form wizard model.
 *
 * Pure step arithmetic and validity aggregation — no DOM — so the flow can be
 * unit-tested without a browser. app.js maps real form controls to
 * `{ name, valid, skipped }` entries and renders the step the model returns.
 */

export const CONNECTION_STEPS = [
  { id: "details", label: "Connection details" },
  { id: "access", label: "Access & safeguards" },
  { id: "review", label: "Review" },
];

export function clampStep(step, count = CONNECTION_STEPS.length) {
  const value = Number.isInteger(step) ? step : 0;
  return Math.min(Math.max(value, 0), Math.max(count - 1, 0));
}

export function nextStep(step, count = CONNECTION_STEPS.length) {
  return clampStep(clampStep(step, count) + 1, count);
}

export function previousStep(step, count = CONNECTION_STEPS.length) {
  return clampStep(clampStep(step, count) - 1, count);
}

/**
 * Aggregate per-field validity for one step. Entries flagged `skipped`
 * (engine-hidden fields such as the Oracle connect string on PostgreSQL)
 * never block progress. Returns the first invalid field in DOM order so the
 * caller can focus it.
 */
export function validateStepFields(fields) {
  const invalid = (fields ?? []).find(
    (field) => field && !field.skipped && !field.valid,
  );
  return {
    valid: !invalid,
    firstInvalid: invalid ? invalid.name : null,
  };
}
