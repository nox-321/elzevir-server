/**
 * foliate-js ouvre ses cadres avec `allow-scripts`, à cause d'un défaut de WebKit (bug 218086) : sans ce droit, les
 * appuis dans la page du livre n'y sont pas transmis. Ailleurs, le droit est inutile : on le retire.
 */
export function restrictSandbox(tokens: string, isWebKit: boolean): string {
  if (isWebKit) return tokens;
  return tokens
    .split(/\s+/)
    .filter((token) => token !== '' && token.toLowerCase() !== 'allow-scripts')
    .join(' ');
}

/**
 * À appeler avant de créer le lecteur. La page du lecteur n'a pas d'autres cadres que ceux du livre, et foliate-js
 * reste identique à l'original : c'est la pose de l'attribut `sandbox` qui est filtrée.
 */
export function installSandboxFilter(): void {
  const isWebKit = navigator.vendor.startsWith('Apple');
  HTMLIFrameElement.prototype.setAttribute = function setAttribute(name: string, value: string): void {
    const filtered = name.toLowerCase() === 'sandbox' ? restrictSandbox(value, isWebKit) : value;
    Element.prototype.setAttribute.call(this, name, filtered);
  };
}
