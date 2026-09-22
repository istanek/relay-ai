import type { Attachment } from "@/lib/types";
import styles from "./StageAttachments.module.css";

/** Images the model actually received as tool evidence, retained on reload. */
export default function StageAttachments({ attachments }: { attachments?: Attachment[] }) {
  const images = attachments?.filter(item => item.kind === "image" && /^data:image\/(png|jpeg|webp|gif);base64,/i.test(item.data)) ?? [];
  if (!images.length) return null;
  return <details className={`sp-stage-images ${styles.evidence}`}><summary>Image evidence · {images.length}</summary>
    <div className={styles.gallery} role="list">{images.map(item => <figure className={styles.item} role="listitem" key={item.id}>
      <img className={styles.image} src={item.data} alt={item.name} loading="lazy" />
      <figcaption className={styles.caption} title={item.name}>{item.name}</figcaption>
    </figure>)}</div>
  </details>;
}
