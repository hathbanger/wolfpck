import { z } from 'zod'
import { isTokenPassModel } from './token-pass.ts'

export const bindingSchema = z
  .object({
    provider: z.enum([
      'openai',
      'anthropic',
      'openrouter',
      'vercel-token-pass',
      'ollama',
      'codex-local',
      'codex-account',
      'claude-code',
      'antigravity',
    ]),
    model: z.string().regex(/^[\w.:/-]{1,120}$/),
    effort: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,15}$/)
      .optional(),
  })
  .strict()
  .refine((binding) => binding.provider !== 'vercel-token-pass' || isTokenPassModel(binding.model), {
    message: 'This model is outside the Token Pass catalog.',
    path: ['model'],
  })
