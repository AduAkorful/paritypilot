"use client";

import { Player } from "@/components/animatic-player";
import { scenes } from "@/lib/animatic-scenes";
import { flows } from "@/lib/storyboard";

export function AnimaticView() {
  const problems = flows.flatMap((flow) => {
    const count = scenes[flow.id]?.length ?? 0;
    return count === flow.beats.length ? [] : [`${flow.name}: ${count} scenes for ${flow.beats.length} beats`];
  });

  if (problems.length > 0) {
    return (
      <p className="text-sm text-short" role="alert">
        {problems.join(" ")}
      </p>
    );
  }

  return <Player flows={flows} scenes={scenes} stage={{ width: 1180, height: 700 }} />;
}
