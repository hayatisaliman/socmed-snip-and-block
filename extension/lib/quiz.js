export const QUIZ_LENGTH = 100;
const OPS = ['+', '−', '×', '÷'];
const strong = op => op === '×' || op === '÷';
const PAIRS = OPS.flatMap(a => OPS.map(b => [a, b])).filter(([a, b]) => a !== b && (strong(a) || strong(b)));

function apply(a, op, b) {
  if (op === '+') return a + b;
  if (op === '−') return a - b;
  if (op === '×') return a * b;
  return b && a % b === 0 ? a / b : NaN;
}

// solve — × and ÷ before + and −, otherwise left to right; NaN when a division isn't whole
export function solve(a, op1, b, op2, c) {
  if (strong(op2) && !strong(op1)) return apply(a, op1, apply(b, op2, c));
  return apply(apply(a, op1, b), op2, c);
}

// makeQuestion — three numbers, two different operators including × or ÷, whole answer from 0 to 300
export function makeQuestion(rand = Math.random) {
  const n = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  for (;;) {
    const [op1, op2] = PAIRS[n(0, PAIRS.length - 1)];
    let a;
    let b;
    let c;
    if (strong(op2) && !strong(op1)) {
      a = n(2, 30);
      c = n(2, 12);
      b = op2 === '÷' ? c * n(2, 12) : n(2, 12);
    } else {
      b = strong(op1) ? n(2, 12) : n(2, 30);
      a = op1 === '÷' ? b * n(2, 12) : strong(op1) ? n(2, 12) : n(2, 30);
      const left = apply(a, op1, b);
      if (op2 === '÷') {
        const divisors = [];
        for (let d = 2; d <= 12; d++) if (left % d === 0 && left / d > 1) divisors.push(d);
        if (!divisors.length) continue;
        c = divisors[n(0, divisors.length - 1)];
      } else {
        c = op2 === '×' ? n(2, 12) : n(2, 30);
      }
    }
    const answer = solve(a, op1, b, op2, c);
    if (Number.isInteger(answer) && answer >= 0 && answer <= 300) return { text: `${a} ${op1} ${b} ${op2} ${c}`, answer };
  }
}
