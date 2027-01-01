const verdicts = {
  transit: "Possible dip · unverified lead",
  "no-transit": "No clear dips",
  "eclipsing-binary": "Two stars may be passing in front of each other.",
  variable: "The star’s own brightness appears to change.",
  "transient-outburst": "A brief burst of light was detected.",
  "no-change": "No clear change in brightness.",
  artifact: "The telescope or data processing may explain the signal.",
  uncertain: "Unclear evidence",
};
export function outcomeLabel(verdict, replies) {
  if (verdict === "transit" && replies === 1)
    return "One AI reported a possible dip. Unconfirmed.";
  return Object.hasOwn(verdicts, verdict)
    ? verdicts[verdict]
    : "No public verdict";
}
