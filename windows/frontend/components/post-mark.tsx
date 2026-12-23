/** Post's icon: the glossy blue envelope with the P, the same art as Post for Android and the Post web app. */
export function PostMark({ className }: { className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src="/post-icon.png" alt="Post" className={className} draggable={false} />;
}
