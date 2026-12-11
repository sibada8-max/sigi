import { hash, verify } from '@node-rs/argon2';

// Argon2id con parámetros recomendados por OWASP (m=19 MiB, t=2, p=1).
const OPCIONES = { algorithm: 2 /* Argon2id */, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (plano: string) => hash(plano, OPCIONES);

export async function verificarPassword(hashGuardado: string, plano: string): Promise<boolean> {
  try {
    return await verify(hashGuardado, plano);
  } catch {
    return false;
  }
}

// Hash fijo para igualar el tiempo de respuesta cuando el usuario no existe.
let hashSenuelo: string | null = null;
export async function verificarSenuelo(plano: string): Promise<void> {
  hashSenuelo ??= await hashPassword('senuelo-sin-uso-0000');
  await verificarPassword(hashSenuelo, plano);
}

/** Contraseña temporal legible para restablecimientos (12 caracteres, letras y números). */
export function generarPasswordTemporal(): string {
  const letras = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
  const digitos = '23456789';
  const todos = letras + digitos;
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const chars = Array.from(bytes, (b) => todos[b % todos.length]!);
  chars[0] = letras[bytes[0]! % letras.length]!;
  chars[1] = digitos[bytes[1]! % digitos.length]!;
  return chars.join('');
}
