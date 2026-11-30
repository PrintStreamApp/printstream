import assert from 'node:assert/strict'
import test from 'node:test'
import { joinSentencesIn } from './sentences'

test('sentences are joined with a space where the language spaces them', () => {
  assert.equal(joinSentencesIn('en-US', ['Saved.', 'Reload to see it.']), 'Saved. Reload to see it.')
  assert.equal(joinSentencesIn('fr-FR', ['Enregistré.', 'Rechargez.']), 'Enregistré. Rechargez.')
})

test('Chinese and Japanese sentences follow one another with no space', () => {
  assert.equal(joinSentencesIn('zh-CN', ['已保存。', '请重新加载。']), '已保存。请重新加载。')
  assert.equal(joinSentencesIn('ja-JP', ['保存しました。', '再読み込みしてください。']), '保存しました。再読み込みしてください。')
})

test('absent optional sentences leave no stray separator', () => {
  assert.equal(joinSentencesIn('en-US', ['Saved.', '', null, undefined, false, 'Done.']), 'Saved. Done.')
  assert.equal(joinSentencesIn('en-US', [null, 'Only one.']), 'Only one.')
})
