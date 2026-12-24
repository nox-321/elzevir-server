import type { Role } from '../repos/users.js';

export type RouteMethod = 'GET' | 'POST';

/** Ce qu'un gestionnaire reçoit (`docs/MODULES.md`). `params` et `query` n'ont pas de prototype : un nom absent vaut `undefined`. */
export interface ModuleRequest {
  readonly method: RouteMethod;
  /** Chemin relatif au module, tel qu'il a été demandé. */
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly user: { readonly id: number; readonly username: string; readonly role: Role };
}

export type RouteHandler = (req: ModuleRequest) => unknown;

/** Objet donné à `routes(router, ctx)`. */
export interface ModuleRouter {
  get(path: string, handler: RouteHandler): void;
  post(path: string, handler: RouteHandler): void;
}

interface Route {
  method: RouteMethod;
  segments: string[];
  handler: RouteHandler;
}

const PARAM = /^:[A-Za-z_][A-Za-z0-9_]*$/;
/** Caractères qu'une adresse transmet tels quels ; « . » et « .. » seraient résolus par le navigateur. */
const FIXED = /^(?!\.\.?$)[A-Za-z0-9._~-]+$/;

const split = (path: string): string[] => (path === '/' ? [] : path.slice(1).split('/'));

function matchSegments(pattern: string[], segments: string[]): Record<string, string> | null {
  if (pattern.length !== segments.length) return null;
  const params = Object.create(null) as Record<string, string>;
  for (const [index, expected] of pattern.entries()) {
    const segment = segments[index] as string;
    if (!expected.startsWith(':')) {
      if (segment !== expected) return null;
    } else if (segment === '') return null;
    else params[expected.slice(1)] = segment;
  }
  return params;
}

/** Routes déclarées par un module. La première déclarée qui convient l'emporte. */
export class RouteTable {
  private readonly routes: Route[] = [];
  private closed = false;

  readonly router: ModuleRouter = Object.freeze<ModuleRouter>({
    get: (path, handler) => this.declare('GET', path, handler),
    post: (path, handler) => this.declare('POST', path, handler),
  });

  /** Plus aucune déclaration n'est acceptée. */
  close(): void {
    this.closed = true;
  }

  /** Gestionnaire et paramètres, ou méthodes acceptées à ce chemin (aucune : chemin inconnu). */
  match(method: string, path: string): { handler: RouteHandler; method: RouteMethod; params: Record<string, string> } | { allowed: RouteMethod[] } {
    let segments: string[];
    try {
      // Découpé avant d'être décodé : un paramètre peut contenir « / ».
      segments = split(path).map(decodeURIComponent);
    } catch {
      return { allowed: [] };
    }
    const allowed = new Set<RouteMethod>();
    for (const route of this.routes) {
      const params = matchSegments(route.segments, segments);
      if (!params) continue;
      if (route.method === method) return { handler: route.handler, method: route.method, params };
      allowed.add(route.method);
    }
    return { allowed: [...allowed].sort() };
  }

  private declare(method: RouteMethod, path: string, handler: RouteHandler): void {
    const call = `router.${method.toLowerCase()}(${JSON.stringify(path)})`;
    if (this.closed) throw new Error(`${call} : à appeler pendant routes().`);
    if (typeof handler !== 'function') throw new TypeError(`${call} : fonction attendue.`);
    const segments = typeof path === 'string' && path.startsWith('/') ? split(path) : null;
    const names = segments?.filter((segment) => segment.startsWith(':')) ?? [];
    if (!segments?.every((segment) => PARAM.test(segment) || FIXED.test(segment)) || new Set(names).size !== names.length) {
      throw new Error(`${call} : chemin invalide.`);
    }
    // « /livre/:a » et « /livre/:b » désignent les mêmes adresses.
    const shape = (list: string[]): string => list.map((segment) => (segment.startsWith(':') ? ':' : segment)).join('/');
    if (this.routes.some((route) => route.method === method && route.segments.length === segments.length && shape(route.segments) === shape(segments))) {
      throw new Error(`${call} : route déjà déclarée.`);
    }
    this.routes.push({ method, segments, handler });
  }
}
