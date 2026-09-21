import type { Attachment } from "@/lib/types";

/** Images the model actually received as tool evidence, retained on reload. */
export default function StageAttachments({ attachments }: { attachments?: Attachment[] }) {
  const images = attachments?.filter(item => item.kind === "image" && /^data:image\/(png|jpeg|webp|gif);base64,/i.test(item.data)) ?? [];
  if (!images.length) return null;
  return <details className="sp-stage-images"><summary>Image evidence · {images.length}</summary>
    <ul>{images.map(item => <li key={item.id}><img src={item.data} alt={item.name} loading="lazy" /><span>{item.name}</span></li>)}</ul>
  </details>;
}
