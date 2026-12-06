/** Short, plain-language definitions shown next to trading terms. Keys keep their original names; the words shown to people changed. */
export const glossary = {
  protectedSurplus: "Minimum profit: the least you make after fees if the market resolves normally. It is the minimum payout minus what you spend. Markets are ranked by this.",
  optimisticSurplus: "What you could make if every buy fills near the expected price. Shown as \u201cup to\u201d. It does not rank or qualify a market.",
  minimumPayout: "The least the basket pays if the market resolves normally and every buy fills at its quoted minimum.",
  basket: "One buy on each of a market's outcomes, made together. A YES basket pays on the winning outcome; a NO basket pays on every outcome that does not win.",
  leg: "One of the buys in a basket. There is one per outcome.",
  budget: "The amount you are willing to spend across all the buys of a basket. It is what you spend, not a profit target.",
} as const;
