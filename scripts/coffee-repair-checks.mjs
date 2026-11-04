// User/test supplied behavioral expectations for a NEW repair task. These do
// not mutate or pretend to strengthen the completed task's frozen contract.
const click = selector => ({ action: 'click', selector });
const fill = (selector, value) => ({ action: 'fill', selector, value });
const reload = { action: 'reload' };
const add = click('.add[data-id="midnight-assembly"]'), open = click('#cartOpen');
const increment = click('#cartItems .ci:first-child button[data-act="inc"]');
const three = [add, open, increment, increment];
const discounted = [fill('#discInput', 'NIGHT10'), click('#discApply')];
const order = [...three, click('#checkout'), click('#confirmOrder')];
const native = (description, steps, assertion, selector, expected) => ({
  kind: 'browser', target: 'relay-test/index.html', description, steps, assertion, selector,
  ...(expected === undefined ? {} : { expected }),
});
export const coffeeRepairChecks = [
  // The production native setup adapter fills text inputs/textarea only. Keep
  // the product's accessible number input: actual typing/invalid-number cases
  // are exercised by the independent Chrome command, not faked here.
  native('Cart quantity changed with the real plus controls persists after close and reload',
    [...three, click('#cartClose'), reload, open], 'value', '#cartItems .qty-num', '3'),
  native('Three saved items move back to cart after reload without loss',
    [...three, click('#cartItems .save-btn'), reload, open, click('#savedItems .mv-back')], 'value', '#cartItems .qty-num', '3'),
  native('NIGHT10 deducts $2.40 from $24 merchandise; with $5 standard shipping total is $26.60',
    [add, open, ...discounted], 'text_contains', '#cartTotal', '$26.60'),
  native('Four $24 bags receive $9.60 discount and free standard shipping; total is $86.40',
    [...three, increment, ...discounted], 'text_contains', '#cartTotal', '$86.40'),
  native('Checkout opens a visible real order-review dialog before confirmation',
    [add, open, click('#checkout')], 'visible', '#reviewDialog'),
  native('Explicit demo confirmation records the purchased product in visible order history',
    order, 'text_contains', '#orderHistory', 'Midnight Assembly'),
  native('Repeating the confirmed order restores all three purchased bags to the cart',
    [...order, click('#orderHistory .repeat')], 'value', '#cartItems .qty-num', '3'),
  native('A product Compare action opens a real comparison containing that product',
    [click('.card .cmp-btn[data-id="midnight-assembly"]'), click('#compareOpen')], 'text_contains', '#compareBody', 'Midnight Assembly'),
];
export const coffeeRepairUncovered = [
  'The eight native checks are targeted regressions, not coverage of all seventeen requested behaviors.',
  'Native fill supports text inputs/textarea only; real number-input typing and invalid values are covered by the independent Chrome command.',
  'Actual JSON download/import and malformed-state preservation require independent file-input checks.',
  'Actual print CSS must render the purchased receipt without invoking the native print dialog.',
  'Keyboard focus/Escape/typing, 360px/768px layout, reduced-motion/toggle and all other original behaviors still require executed evidence.',
  'The full independent eighteen-scenario suite must pass; source substrings and initial page load do not prove these behaviors.',
];

export function coffeeRepairContract(projectCheck, originalChecklist) {
  const acceptance = [...originalChecklist.matchAll(/^\d+\. (.+)$/gm)].map(match => match[1]);
  if (acceptance.length !== 18) throw new Error('Expected the exact original eighteen-item user checklist, including final regression');
  const checks = [...coffeeRepairChecks];
  const nativeCoverage = { 5: [0], 6: [1], 7: [2, 3], 8: [3], 9: [4, 5], 10: [5, 6], 16: [7] };
  return {
    objective: 'Repair the incomplete relay-test coffee demo and prove the entire original feature checklist with executed behavioral tests',
    scope: ['Only relay-test/index.html is editable; preserve existing images and original nocturne-demo.'],
    constraints: [
      'Mia implements, Einstein reviews actual behavior, Spark inspects source and executes verification.',
      'The previous completed task, its run records and frozen acceptance contract are historical evidence and must remain unchanged.',
      'Keep existing real product controls and their selectors; do not add fake hidden controls, fabricate receipt results, or special-case the tester.',
      'The supplied package test manifest, local entry wrapper and host tester are immutable. Run the existing pinned project test through verification; do not replace it with a model-written test.',
      'No external publication, accounts, purchases, network dependencies or native print dialogs.',
    ],
    acceptance, checks, coverageVersion: 1,
    coverage: acceptance.map((_text, acceptanceIndex) => ({ acceptanceIndex, kind: 'behavior', checkIndexes: nativeCoverage[acceptanceIndex] || [], projectChecks: [projectCheck] })),
    decisions: ['This is a new repair task in the existing Spark/Mia conversation.', 'All eighteen independent scenarios must pass on final current bytes.'],
    risks: ['Multiple old handlers can conflict; inspect existing event wiring and avoid appending disconnected duplicate logic.'],
  };
}
