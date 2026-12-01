export function operatorAllowlist(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const raw = env.OPERATOR_PUBKEYS ?? "";
  return new Set(
    raw
      .split(",")
      .map((value) => value.trim())
      .filter((value) => value.length > 0),
  );
}

export function isOperator(publicKey: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return operatorAllowlist(env).has(publicKey);
}
