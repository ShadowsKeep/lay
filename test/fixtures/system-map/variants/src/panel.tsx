export function Panel() {
  return (
    <section>
      // @lay writes this-is-jsx-text-not-a-comment
      {/* @lay http Hooks */} // @lay writes text-after-an-expression
      <br /> /* @lay writes text-after-a-tag */
      <p>{'/* @lay writes a-string */'}</p>
    </section>
  );
}
