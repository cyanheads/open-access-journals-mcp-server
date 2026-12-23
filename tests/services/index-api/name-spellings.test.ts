/**
 * @fileoverview Which spellings of a name are searched beside the one given.
 * @module tests/services/index-api/name-spellings.test
 */

import { describe, expect, it } from 'vitest';
import { withSpellings } from '@/services/index-api/name-spellings.js';

describe('the spellings of a name', () => {
  it.each<[name: string, others: string[]]>([
    ["King's College London", ['King’s College London', 'King s College London']],
    ['King’s College London', ["King's College London", 'King s College London']],
    ['King‘s College', ["King's College", 'King’s College', 'King s College']],
    ['Kingʼs College', ["King's College", 'King’s College', 'King s College']],
    ['King＇s College', ["King's College", 'King’s College', 'King s College']],
    ['Hawaiʻi', ["Hawai'i", 'Hawai’i', 'Hawai i']],
    // The index reads these marks as a space, so that spelling is the one given.
    ['King´s College', ["King's College", 'King’s College']],
    ['King`s College', ["King's College", 'King’s College']],
    ['King′s College', ["King's College", 'King’s College']],
    ['King‛s College', ["King's College", 'King’s College']],
    ['Taylor & Francis', ['Taylor and Francis', 'Taylor &amp; Francis']],
    ['Taylor and Francis', ['Taylor & Francis', 'Taylor &amp; Francis']],
    ['Taylor &amp; Francis', ['Taylor and Francis', 'Taylor & Francis']],
    ['Taylor ＆ Francis', ['Taylor and Francis', 'Taylor &amp; Francis']],
    ['TAYLOR AND FRANCIS', ['TAYLOR & FRANCIS', 'TAYLOR &amp; FRANCIS']],
    ['Texas A&M University', ['Texas A and M University', 'Texas A &amp; M University']],
    ['Soils, and  Water', ['Soils, & Water', 'Soils, &amp; Water']],
    ['Law and Order and Peace', ['Law & Order & Peace', 'Law &amp; Order &amp; Peace']],
    [
      "Brigham and Women's Hospital",
      [
        "Brigham & Women's Hospital",
        "Brigham &amp; Women's Hospital",
        'Brigham and Women’s Hospital',
        'Brigham & Women’s Hospital',
        'Brigham &amp; Women’s Hospital',
        'Brigham and Women s Hospital',
        'Brigham & Women s Hospital',
        'Brigham &amp; Women s Hospital',
      ],
    ],
  ])('%s', (name, others) => {
    expect(withSpellings([name])).toEqual([name, ...others]);
  });

  it('are at most nine beside a name that mixes them', () => {
    const name = "Women's, Children’s & Mothers and Fathers";
    const spellings = withSpellings([name]);
    expect(spellings).toHaveLength(10);
    expect(new Set(spellings).size).toBe(10);
    expect(spellings[0]).toBe(name);
  });

  it.each([
    'University of Washington',
    'Kings College London',
    'Università Ca’ Foscari',
    "Teachers' College",
    "'Marin Drăcea' Institute",
    'Arts et Métiers',
    'Forschung und Lehre',
    'Ciencia y Tecnología',
    'Ricerca e Sviluppo',
    'Anderson Rand',
    'Sand-and-gravel',
    "Unit 5'3",
  ])('are none for %s', (name) => {
    expect(withSpellings([name])).toEqual([name]);
  });
});

describe('the spellings of a list', () => {
  it('follow their name, and one that is there already is not repeated', () => {
    expect(withSpellings(['Science & Art', 'Paris', 'Science and Art', "l'Eau"])).toEqual([
      'Science & Art',
      'Science &amp; Art',
      'Paris',
      'Science and Art',
      "l'Eau",
      'l’Eau',
      'l Eau',
    ]);
  });

  it('leave the names given as they are, repeats included', () => {
    const names = ['Paris', 'paris', 'Paris'];
    expect(withSpellings(names)).toEqual(names);
    expect(withSpellings([])).toEqual([]);
  });
});
