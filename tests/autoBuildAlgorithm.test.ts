import { describe, expect, it } from 'vitest'
import { capTargetLevels, runAutoBuild } from '~/lib/autoBuildAlgorithm'
import type { Armor, Weapon } from '~/stores/equipment'

type Part = Armor['part']
const PARTS: Part[] = ['head', 'chest', 'arms', 'waist', 'legs']

function armor(id: string, part: Part, skills: [string, number][], driftstoneSlots = 0, defense = 100): Armor {
  return {
    id: `${id}-${part}`,
    name: `${id}-${part}`,
    nameEn: id,
    setName: id,
    setNameEn: id,
    part,
    defense,
    skills: skills.map(([skillId, level]) => ({ skillId, level })),
    driftstoneSlots,
    image: '',
  }
}

function weapon(id: string, skills: [string, number][], attack = 1000): Weapon {
  return {
    id,
    name: id,
    nameEn: id,
    type: 'long-sword',
    attack,
    element: null,
    affinity: 0,
    spSkill: null,
    skills: skills.map(([skillId, level]) => ({ skillId, level })),
    image: '',
  }
}

function emptyArmor(): Record<Part, Armor[]> {
  return { head: [], chest: [], arms: [], waist: [], legs: [] }
}

const skillMap = new Map([
  ['attack-boost', { id: 'attack-boost', maxLevel: 5, name: '攻擊' }],
  ['weakness-exploit', { id: 'weakness-exploit', maxLevel: 5, name: '弱點特效' }],
  ['guard', { id: 'guard', maxLevel: 5, name: '防禦' }],
])

describe('runAutoBuild', () => {
  it('picks the pieces that reach the target skill', () => {
    const all = emptyArmor()
    for (const p of PARTS) {
      all[p].push(armor('atk', p, [['attack-boost', 1]]))
      all[p].push(armor('def', p, [['guard', 1]], 0, 200))
    }
    const { builds } = runAutoBuild({ targetSkills: [{ skillId: 'attack-boost', desiredLevel: 5 }] }, all, skillMap)
    expect(builds[0]!.coveragePercent).toBe(100)
    for (const p of PARTS) expect(builds[0]!.armor[p]!.id).toBe(`atk-${p}`)
    expect(builds[0]!.unmetSkills).toEqual([])
  })

  it('keeps locked pieces as they are', () => {
    const all = emptyArmor()
    for (const p of PARTS) {
      all[p].push(armor('atk', p, [['attack-boost', 1]]))
      all[p].push(armor('def', p, [['guard', 1]]))
    }
    const locked = { head: all.head[1]! }
    const { builds } = runAutoBuild(
      { targetSkills: [{ skillId: 'attack-boost', desiredLevel: 5 }], lockedArmor: locked },
      all,
      skillMap,
    )
    expect(builds[0]!.armor.head!.id).toBe('def-head')
    expect(builds[0]!.unmetSkills).toEqual([{ skillId: 'attack-boost', name: '攻擊', missing: 1 }])
  })

  it('fills driftstone slots only when driftstones are included', () => {
    const all = emptyArmor()
    for (const p of PARTS) all[p].push(armor('slot', p, [], 1))
    const request = {
      targetSkills: [{ skillId: 'attack-boost', desiredLevel: 3 }],
      driftstoneSkillIds: new Set(['attack-boost']),
    }

    const off = runAutoBuild({ ...request, includeDriftstones: false }, all, skillMap)
    expect(off.builds[0]!.driftstoneAssignments).toBeUndefined()
    expect(off.builds[0]!.coveragePercent).toBe(0)

    const on = runAutoBuild({ ...request, includeDriftstones: true }, all, skillMap)
    const assigned = Object.values(on.builds[0]!.driftstoneAssignments!).flat().filter(Boolean)
    expect(assigned).toHaveLength(3)
    expect(on.builds[0]!.coveragePercent).toBe(100)
  })

  it('counts the driftstones a locked piece keeps, so the plan matches what gets applied', () => {
    const all = emptyArmor()
    for (const p of PARTS) all[p].push(armor('slot', p, [], 1))
    const { builds } = runAutoBuild({
      targetSkills: [{ skillId: 'attack-boost', desiredLevel: 5 }],
      includeDriftstones: true,
      driftstoneSkillIds: new Set(['attack-boost']),
      lockedArmor: { head: all.head[0]!, legs: all.legs[0]!, waist: all.waist[0]! },
      lockedDriftstones: { head: ['guard'], legs: ['attack-boost'] },
    }, all, skillMap)
    const plan = builds[0]!
    // Locked sockets stay as they are: the wrong skill, the right one, and an empty one
    expect(plan.driftstoneAssignments).toEqual({
      head: ['guard'], chest: ['attack-boost'], arms: ['attack-boost'], waist: [], legs: ['attack-boost'],
    })
    expect(plan.skillSummary.find(s => s.id === 'attack-boost')!.total).toBe(3)
    expect(plan.unmetSkills).toEqual([{ skillId: 'attack-boost', name: '攻擊', missing: 2 }])
  })

  it('does not push a skill past its max on top of a locked piece\'s driftstone', () => {
    const all = emptyArmor()
    for (const p of PARTS) all[p].push(armor('slot', p, [], 1))
    const { builds } = runAutoBuild({
      targetSkills: [{ skillId: 'focus', desiredLevel: 3 }],
      includeDriftstones: true,
      driftstoneSkillIds: new Set(['focus']),
      lockedArmor: { legs: all.legs[0]! },
      lockedDriftstones: { legs: ['focus'] },
    }, all, new Map([['focus', { id: 'focus', maxLevel: 3, name: '集中' }]]))
    const stones = Object.values(builds[0]!.driftstoneAssignments!).flat().filter(Boolean)
    expect(builds[0]!.driftstoneAssignments!.legs).toEqual(['focus'])
    expect(stones).toHaveLength(3)
    expect(builds[0]!.skillSummary).toEqual([{ id: 'focus', name: '集中', total: 3, max: 3, overflow: false }])
  })

  it('returns at most the requested number of builds, best first', () => {
    const all = emptyArmor()
    for (const p of PARTS) {
      all[p].push(armor('a', p, [['attack-boost', 1]]))
      all[p].push(armor('b', p, [['weakness-exploit', 1]]))
    }
    const { builds } = runAutoBuild(
      { targetSkills: [{ skillId: 'attack-boost', desiredLevel: 5 }], topK: 2 },
      all,
      skillMap,
    )
    expect(builds).toHaveLength(2)
    expect(builds.map(b => b.rank)).toEqual([1, 2])
    expect(builds[0]!.score).toBeGreaterThanOrEqual(builds[1]!.score)
  })

  it('picks the weapon whose skills close the gap', () => {
    const all = emptyArmor()
    for (const p of PARTS) all[p].push(armor('atk', p, [['attack-boost', 1]]))
    const weapons = [
      weapon('plain', [], 2000),
      weapon('we', [['weakness-exploit', 3]], 1500),
    ]
    const { builds } = runAutoBuild(
      { targetSkills: [{ skillId: 'attack-boost', desiredLevel: 5 }, { skillId: 'weakness-exploit', desiredLevel: 3 }], weapons },
      all,
      skillMap,
    )
    expect(builds[0]!.weapon!.id).toBe('we')
    expect(builds[0]!.coveragePercent).toBe(100)
  })

  it('breaks skill ties by attack', () => {
    const all = emptyArmor()
    for (const p of PARTS) all[p].push(armor('atk', p, [['attack-boost', 1]]))
    const weapons = [weapon('weak', [], 1000), weapon('strong', [], 2000)]
    const { builds } = runAutoBuild(
      { targetSkills: [{ skillId: 'attack-boost', desiredLevel: 5 }], weapons },
      all,
      skillMap,
    )
    expect(builds.map(b => b.weapon!.id)).toEqual(['strong', 'weak'])
  })

  it('keeps a locked weapon and leaves the weapon empty without a pool', () => {
    const all = emptyArmor()
    for (const p of PARTS) all[p].push(armor('atk', p, [['attack-boost', 1]]))
    const locked = weapon('locked', [])
    const withLock = runAutoBuild(
      { targetSkills: [{ skillId: 'attack-boost', desiredLevel: 5 }], lockedWeapon: locked, weapons: [weapon('other', [['attack-boost', 2]])] },
      all,
      skillMap,
    )
    expect(withLock.builds[0]!.weapon!.id).toBe('locked')

    const noPool = runAutoBuild({ targetSkills: [{ skillId: 'attack-boost', desiredLevel: 5 }] }, all, skillMap)
    expect(noPool.builds[0]!.weapon).toBeNull()
  })
})

describe('capTargetLevels', () => {
  it('lowers targets saved before a data sync cut the skill\'s max level', () => {
    const max: Record<string, number> = { focus: 3, 'attack-boost': 5 }
    const saved = [{ skillId: 'focus', desiredLevel: 5 }, { skillId: 'attack-boost', desiredLevel: 4 }, { skillId: 'gone', desiredLevel: 2 }]
    expect(capTargetLevels(saved, id => max[id])).toEqual([
      { skillId: 'focus', desiredLevel: 3 },
      { skillId: 'attack-boost', desiredLevel: 4 },
      { skillId: 'gone', desiredLevel: 2 },
    ])
  })
})
