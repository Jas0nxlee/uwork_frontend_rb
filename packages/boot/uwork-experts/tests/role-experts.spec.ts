/** The four role expert packs validate against the client schema, stay inside every bound and carry no private data. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { publicPack, type ExpertPack } from '../src/catalog.ts'
import { ROLE_IDS } from '../../../../scripts/gen-role-experts.ts'

const rolesDir = resolve(import.meta.dirname, '../roles')
/** Raw asset content the backend accepts for a next-v1 expert. */
interface RoleContent {
  format: string
  expert: ExpertPack['expert']
  skills: ExpertPack['skills']
  notices: string[]
}
const packOf = (id: string): ExpertPack =>
  JSON.parse(readFileSync(resolve(rolesDir, 'packs', id, 'pack.json'), 'utf8')) as ExpertPack
const contentOf = (id: string): RoleContent =>
  JSON.parse(readFileSync(resolve(rolesDir, 'packs', id, 'content.json'), 'utf8')) as RoleContent

/** Published packs are text-only: no credential literals, local home paths or internal hosts. */
const privateData = [
  /BEGIN [A-Z ]*PRIVATE KEY/u,
  /(?:api[_-]?key|access[_-]?token|password)\s*[:=]\s*\S{6,}/iu,
  /Bearer\s+[\w.-]{12,}/u,
  /\/Users\/|\/home\/|\\Users\\/u,
  /\.ucas\.com\.cn/u,
  /192\.168\./u,
  /\b10\.\d+\.\d+\.\d+\b/u,
  /\bsk-\w{8,}/u,
]

const expectedSkillIds: Record<string, string[]> = {
  'hardware-design-engineer': [
    'schematic-bom-review', 'component-selection-alternates', 'derating-thermal-check',
    'pcb-rule-check', 'basic-circuit-block-design',
  ],
  'embedded-software-engineer': [
    'embedded-code-implementation', 'static-analysis-coding-review', 'change-impact-analysis',
    'interface-protocol-conformance', 'test-coverage-review',
  ],
  'quality-compliance-engineer': [
    'standard-clause-audit', 'quality-problem-zeroing', 'quality-system-document-review',
    'technical-state-configuration-review',
  ],
  'document-knowledge-engineer': [
    'office-deliverable-generation', 'document-parsing-structuring', 'knowledge-retrieval-research',
    'technical-writing-review',
  ],
}

describe('role expert packs', () => {
  it('publishes exactly the four role ids with the designed skill sets in order', () => {
    expect([...ROLE_IDS]).toEqual(Object.keys(expectedSkillIds))
    for (const id of ROLE_IDS) {
      const pack = packOf(id)
      expect(pack.expert.id).toBe(id)
      expect(pack.expert.revision).toBe(1)
      expect(pack.expert.skillIds).toEqual(expectedSkillIds[id])
      expect(pack.skills.map(skill => skill.id)).toEqual(pack.expert.skillIds)
    }
  })

  it('keeps every skill, notice and the whole canonical pack within the published bounds', () => {
    for (const id of ROLE_IDS) {
      const pack = packOf(id)
      const { bytes, entry } = publicPack(pack)
      expect(entry.size).toBe(bytes.length)
      expect(entry.size).toBeLessThanOrEqual(2 * 1024 * 1024)
      expect(pack.skills.length).toBeLessThanOrEqual(16)
      expect(pack.notices.length).toBeGreaterThanOrEqual(1)
      expect(pack.notices.length).toBeLessThanOrEqual(24)
      for (const skill of pack.skills) {
        expect(skill.content.length).toBeGreaterThan(1000)
        expect(skill.content.length).toBeLessThanOrEqual(65536)
        expect(skill.description.length).toBeLessThanOrEqual(1024)
        expect(skill.revision).toBe(1)
      }
      for (const notice of pack.notices) expect(notice.length).toBeLessThanOrEqual(32768)
      expect(pack.expert.systemPrompt.length).toBeLessThanOrEqual(32768)
      expect(pack.expert.systemPromptEn.length).toBeLessThanOrEqual(32768)
      expect(pack.expert.identity.length).toBeLessThanOrEqual(1024)
      expect(pack.expert.description.length).toBeLessThanOrEqual(1024)
      expect(pack.expert.name.length).toBeLessThanOrEqual(128)
      expect(pack.expert.tags.length).toBeGreaterThanOrEqual(1)
      expect(pack.expert.starterPrompts.length).toBe(3)
    }
  })

  it('ships the raw asset content the backend expects and the canonical pack from the same texts', () => {
    for (const id of ROLE_IDS) {
      const content = contentOf(id)
      const pack = packOf(id)
      expect(content.format).toBe('next-v1')
      expect(content.expert).toEqual(pack.expert)
      expect(content.skills).toEqual(pack.skills)
      expect(content.notices).toEqual(pack.notices)
      const regenerated = publicPack({ expert: content.expert, skills: content.skills, notices: content.notices })
      expect(regenerated.bytes.toString('utf8')).toBe(readFileSync(resolve(rolesDir, 'packs', id, 'pack.json'), 'utf8'))
      expect(JSON.stringify(regenerated.entry)).toBe(JSON.stringify(publicPack(pack).entry))
    }
  })

  it('carries the product licence and the licence of every adapted open-source skill', () => {
    const required = new Map<string, string[]>([
      ['hardware-design-engineer', ['MIT License', 'Copyright (c) 2026 DeepSeek', 'Andrew Klofas', 'settchan2003']],
      ['embedded-software-engineer', ['MIT License', 'Copyright (c) 2026 DeepSeek']],
      ['quality-compliance-engineer', ['MIT License', 'Copyright (c) 2026 DeepSeek', 'Ricardo Romão Marques Braga']],
      ['document-knowledge-engineer', ['MIT License', 'Copyright (c) 2026 DeepSeek']],
    ])
    for (const id of ROLE_IDS) {
      const joined = packOf(id).notices.join('\n')
      for (const needle of required.get(id) ?? []) expect(joined).toContain(needle)
      // Derived skills name their upstream source and that changes were made.
      const derived = packOf(id).skills.filter(skill => skill.content.includes('改编自') || skill.content.includes('借鉴了'))
      for (const skill of derived) {
        expect(skill.content).toContain('MIT 许可')
        expect(skill.content).not.toContain('references/')
        expect(skill.content).not.toMatch(/\.py\b(?!\s*[`)]*$)/mu)
      }
    }
  })

  it('requires the real knowledge-base MCP tool prefix and never asks the model to edit mcpServers', () => {
    for (const id of ROLE_IDS) {
      const pack = packOf(id)
      expect(pack.expert.systemPrompt).toContain('mcp__ucas-rag-v2__')
      expect(pack.expert.systemPromptEn).toContain('mcp__ucas-rag-v2__')
      expect(pack.expert.systemPrompt).toContain('kb_id')
      expect(pack.expert.systemPrompt).toContain('知识库中未找到')
      expect(pack.expert.systemPromptEn).toContain('not found in the knowledge base')
      // Next has no MCP settings page: the fallback is to tell the user to enable the connection.
      expect(pack.expert.systemPrompt).toContain('设置中启用或联系管理员')
      const joined = [pack.expert.identity, pack.expert.systemPrompt, ...pack.skills.map(skill => skill.content)].join('\n')
      expect(joined).not.toContain('mcpServers')
      expect(joined).not.toMatch(/192\.168\.|Bearer\s+sk-/u)
      // The retired v1 prefix may only appear in the deprecation note, never as an instruction to call it.
      for (const line of joined.split('\n')) {
        if (line.includes('ucas-rag__') && !line.includes('v1')) expect(line).not.toContain('ucas-rag__')
      }
    }
    // The document role ships the retrieval playbook with the real search tool name.
    const retrieval = packOf('document-knowledge-engineer').skills.find(skill => skill.id === 'knowledge-retrieval-research')
    expect(retrieval?.content).toContain('`mcp__ucas-rag-v2__search`')
    expect(retrieval?.content).toContain('`mcp__ucas-rag-v2__list_knowledge_bases`')
  })

  it('contains no credential, home path or internal host in any pack byte', () => {
    for (const id of ROLE_IDS) {
      const pack = packOf(id)
      const text = JSON.stringify(pack) + readFileSync(resolve(rolesDir, 'packs', id, 'content.json'), 'utf8')
      for (const pattern of privateData) expect(text).not.toMatch(pattern)
      expect(text).not.toContain('Bearer ')
    }
  })

  it('states the hardware scope limits and the quality evidence rules in the Chinese persona', () => {
    const hardware = packOf('hardware-design-engineer').expert.systemPrompt
    expect(hardware).toContain('不直接产出可投产的 PCB 工程文件')
    expect(hardware).toContain('必须经工程师复核')
    const quality = packOf('quality-compliance-engineer').expert.systemPrompt
    expect(quality).toContain('合规 ≠ 实质符合')
    expect(quality).toContain('没有条款出处的判断只写成观察或建议')
    const embedded = packOf('embedded-software-engineer').expert.systemPrompt
    expect(embedded).toContain('实现与审查双能')
  })
})
