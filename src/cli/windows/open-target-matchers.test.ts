import { describe, expect, it } from 'vitest'
import type { Repo } from '../../shared/repository/repo-types'
import { matchRepos } from './open-target-matchers'

describe('matchRepos', () => {
  it.skipIf(process.platform === 'win32')(
    'does not select another POSIX project when a path ends in a literal backslash',
    () => {
      const plain: Repo = {
        id: 'plain',
        path: '/workspace/project',
        displayName: 'plain',
        addedAt: 0,
        badgeColor: ''
      }
      const literal: Repo = {
        id: 'literal',
        path: '/workspace/project\\',
        displayName: 'literal',
        addedAt: 0,
        badgeColor: ''
      }
      const repos = [plain, literal]
      expect(matchRepos(repos, 'path:project', '/workspace', null).map((repo) => repo.id)).toEqual([
        'plain'
      ])
      expect(
        matchRepos(repos, 'path:project\\', '/workspace', null).map((repo) => repo.id)
      ).toEqual(['literal'])
      expect(matchRepos([plain], 'path:project\\', '/workspace', null)).toEqual([])
      expect(matchRepos(repos, 'path:project/', '/workspace', null).map((repo) => repo.id)).toEqual(
        ['plain']
      )
    }
  )
})
