import Link from "next/link";
import styles from "./notFound.module.css";

export default function NotFound() {
  return <main className={styles.page}>
    <section>
      <div className={styles.brand}>
        <svg width="30" height="30" viewBox="0 0 30 30" fill="currentColor" aria-hidden="true">
          <path d="M1 7h12l7 8-7 8H1l7-8zM16 7h6l7 8-7 8h-6l7-8z" />
        </svg>Relay AI
      </div>
      <h1>Page not found</h1>
      <p>Your saved chats are still available. Open a generated file from its chat or your working folder.</p>
      <Link href="/">Return to chat</Link>
    </section>
  </main>;
}
