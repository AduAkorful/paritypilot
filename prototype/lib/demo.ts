export const demoLabel = "Prototype demo · simulated";

export const outcomes = [
  { name: "North", yes: 34, no: 66, mark: "square" as const },
  { name: "East", yes: 33, no: 67, mark: "circle" as const },
  { name: "West", yes: 35, no: 65, mark: "diamond" as const },
];

export const legs = [
  { name: "North", spend: "3.400000", fee: "0.034000", expected: "5.450000", minimum: "5.300000" },
  { name: "East", spend: "3.300000", fee: "0.033000", expected: "5.400000", minimum: "5.250000" },
  { name: "West", spend: "3.300000", fee: "0.033000", expected: "5.350000", minimum: "5.200000" },
];

export const quote = {
  budget: "10.000000",
  protectedPayout: "10.450000",
  protected: "0.450000",
  protectedBps: "450",
  optimisticPayout: "10.750000",
  optimistic: "0.750000",
  cancellation: "15.750000",
  solPerSignature: "0.000005",
  solThree: "0.000015",
};

export const inland = {
  name: "Inland",
  question: "Which lock opens first?",
  prices: [40, 40, 40],
  protected: "−0.400000",
  optimistic: "+0.050000",
};

/** Last-known shape only. The stale row must not print these figures. */
export const kilnGhost = [28, 31, 27];
