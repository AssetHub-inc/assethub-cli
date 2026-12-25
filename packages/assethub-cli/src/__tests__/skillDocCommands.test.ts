import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {describe, expect, it} from 'vitest'
import {usage} from '../index.js'
import {SETUP_STEPS} from '../setupCommand.js'

// The bundled agent skill is what artists' assistants follow. A command or flag
// it names that this CLI does not have makes the assistant fail at that step,
// so every one of them must appear in the CLI's own usage text.
// A Windows checkout may turn the file's line endings into CRLF.
// The staff sections appended to it on staff computers count too.
const skill = ['assethub/SKILL.md', 'assethub/references/agent-builder-onboarding.md', 'workspace-skills.md', 'team-skills.md']
  .map(file => readFileSync(fileURLToPath(new URL(`../../skills/${file}`, import.meta.url)), 'utf8'))
  .join('\n')
  .replace(/\r\n/g, '\n')

const VERB = /^[a-z][a-z0-9-]*$/


/** Every `assethub …` invocation in code spans and code blocks. */
const invocations = (): string[] => {
  const code = [
    ...skill.matchAll(/```[a-z]*\n([\s\S]*?)```/g),
    ...skill.matchAll(/`([^`\n]+)`/g),
  ].map(match => match[1])
  return code
    .flatMap(text => text.replace(/\\\n\s*/g, ' ').split('\n'))
    .flatMap(line => [...line.matchAll(/assethub\s+[^#&|;]+/g)].map(m => m[0].trim()))
}

const commandOf = (invocation: string) => {
  const words = invocation.split(/\s+/).slice(1)
  const verbs: string[] = []
  for (const word of words) {
    if (!VERB.test(word) || verbs.length === 3) break
    verbs.push(word)
  }
  return verbs
}

describe('bundled SKILL.md', () => {
  const found = invocations()

  it('names commands at all (the extractor works)', () => {
    expect(found.length).toBeGreaterThan(30)
    expect(found).toContain('assethub skills list --runnable')
  })

  it('names only commands this CLI has', () => {
    const missing = found
      .map(commandOf)
      .filter(verbs => verbs.length > 0)
      .filter(verbs => {
        // Longest documented prefix: `skills official install` and `skills run`
        // are both real; `skills list` is real even though `list --runnable`
        // carries a flag.
        for (let n = verbs.length; n > 0; n--)
          if (usage.includes(`assethub ${verbs.slice(0, n).join(' ')}`)) return false
        return true
      })
      .map(verbs => verbs.join(' '))
    expect([...new Set(missing)]).toEqual([])
  })

  // Agents on Windows run these in PowerShell or cmd.exe. A trailing `\` is
  // not a continuation there (PowerShell runs the first half alone, dropping
  // e.g. the revision pin), `$(…)` is not command substitution in cmd and runs
  // a missing `uuidgen` in PowerShell, and single quotes do not quote in cmd.
  it('writes every command so PowerShell and cmd.exe run it as written', () => {
    const unsafe = found.filter(
      invocation => /\\\s*$|\$\(|\s'[^']*'/.test(invocation),
    )
    const blocks = [...skill.matchAll(/```(?:bash|sh|shell)?\n([\s\S]*?)```/g)]
      .flatMap(match => match[1].split('\n'))
      .filter(line => /\\\s*$|\$\(/.test(line))
    expect([...unsafe, ...blocks]).toEqual([])
  })

  // PowerShell reads an unquoted `@name` as splatting, so `--flag @file.json`
  // never reaches the CLI there. Quoted, it works in every shell.
  it('quotes every @file argument it names', () => {
    const unquoted = found.flatMap(invocation => [...invocation.matchAll(/\s(--[a-z-]+)\s+@[^\s"']+/g)].map(m => m[0].trim()))
    expect(unquoted).toEqual([])
  })

  it('names only flags this CLI documents', () => {
    const flags = new Set(
      found.flatMap(invocation => [...invocation.matchAll(/\s(--[a-z][a-z0-9-]*)/g)].map(m => m[1])),
    )
    const documented = (flag: string) =>
      new RegExp(`${flag}(?![a-z0-9-])`).test(usage)
    const missing = [...flags].filter(flag => !documented(flag))
    expect(missing).toEqual([])
  })

  it('names only setup steps that exist', () => {
    const steps = found
      .filter(invocation => invocation.startsWith('assethub setup'))
      .flatMap(invocation => [...invocation.matchAll(/--(?:only|skip)\s+(\S+)/g)].flatMap(m => m[1].split(',')))
    expect(steps).toEqual(expect.arrayContaining(['mcp', 'skills']))
    expect(steps.filter(step => !(SETUP_STEPS as readonly string[]).includes(step))).toEqual([])
    // Published CLIs may not have this step yet and refuse the whole command.
    expect(steps).not.toContain('agent-builder')
  })

  // Without it the script can answer for another saved login.
  it('names the profile on every Agent Builder script command', () => {
    const commands = skill.split('\n').filter(line => /^node .*agent-builder\.mjs /.test(line))
    expect(commands.map(line => /agent-builder\.mjs (\S+)/.exec(line)![1])).toEqual(['projects', 'pull', 'publish'])
    expect(commands.filter(line => !line.includes('--profile <name>'))).toEqual([])
  })
})
