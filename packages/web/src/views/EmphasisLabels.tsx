/** Reasons stay visible even when a previous matching rule supplies the tone. */
export function EmphasisLabels({ labels }: { labels?: string[] }) {
  return labels?.length ? <span className="emphasis-labels">{labels.map((label, index) => <span className="tone-chip" key={index}>{label}</span>)}</span> : null;
}
