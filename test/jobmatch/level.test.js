import test from 'node:test';
import assert from 'node:assert/strict';
import { LEVELS, levelFromTitle, levelDistance, levelFromYears } from '../../src/jobmatch/level.js';

const CASES = [
  ['Software Engineering Intern', 'intern'],
  ['Intern, Data Science', 'intern'],
  ['Summer 2027 Internship - Backend', 'intern'],
  ['Working Student Frontend', 'intern'],
  ['Software Engineering Trainee', 'intern'],
  ['Intern Manager', 'intern'],
  ['Senior Internal Tools Engineer', 'senior'],
  ['International Sales', null],
  ['Junior Developer', 'junior'],
  ['Jr. Engineer', 'junior'],
  ['Associate Software Engineer', 'junior'],
  ['Software Engineer, New Grad', 'junior'],
  ['Graduate Engineer', 'junior'],
  ['Entry Level Analyst', 'junior'],
  ['Early Career Software Engineer', 'junior'],
  ['Software Engineer I', 'junior'],
  ['SDE-I', 'junior'],
  ['SDE 2', 'mid'],
  ['SDE2', 'mid'],
  ['Software Development Engineer 2', 'mid'],
  ['Engineer (II)', 'mid'],
  ['Product Designer II', 'mid'],
  ['SDE-3', 'senior'],
  ['Software Engineer III, Payments', 'senior'],
  ['Software Engineer IV', 'staff'],
  ['Senior Software Engineer', 'senior'],
  ['Sr. Software Engineer', 'senior'],
  ['Software Engineer, Senior', 'senior'],
  ['Senior Associate Analyst', 'senior'],
  ['Staff Software Engineer', 'staff'],
  ['Lead Engineer', 'staff'],
  ['Team Lead, Backend', 'staff'],
  ['Senior Staff Engineer', 'staff'],
  ['Leadership Development Associate', 'junior'],
  ['Leads Management Analyst', null],
  ['Principal Engineer', 'principal'],
  ['Distinguished Engineer', 'principal'],
  ['Staff Principal Engineer', 'principal'],
  ['Engineering Manager', 'manager'],
  ['Manager, Engineering', 'manager'],
  ['Senior Manager, Engineering', 'manager'],
  ['Head of Engineering', 'manager'],
  ['Director of Product', 'manager'],
  ['Associate Director, Sales', 'manager'],
  ['VP of Engineering', 'manager'],
  ['Chief Technology Officer', 'manager'],
  ['Assistant Manager', 'manager'],
  ['Director, Product Management', 'manager'],
  ['Product Manager', null],
  ['Senior Product Manager', 'senior'],
  ['Associate Product Manager', 'junior'],
  ['Manager, Product Marketing', null],
  ['Senior Manager, Product Marketing - EMEA', 'senior'],
  ['Member of Technical Staff', null],
  ['Staff Accountant', null],
  ['Staff Attorney', null],
  ['Staff Writer', null],
  ['Staff Nurse', null],
  ['Chief of Staff', null],
  ['Lead Generation Specialist', null],
  ['Executive Assistant to the CEO', null],
  ['Sales Associate', null],
  ['Warehouse Associate', null],
  ['Retail Associate', null],
  ['Store Associate', null],
  ['Research Associate', null],
  ['Clinical Research Associate', null],
  ['Associate Attorney', null],
  ['SÉNIOR Engineer', 'senior'],
  ['Software Engineer', null],
];

test('levelFromTitle', () => {
  for (const [title, level] of CASES) assert.equal(levelFromTitle(title), level, title);
});

test('levelFromTitle never throws on odd input', () => {
  for (const v of [undefined, null, 3, {}, [], '', '   ', '---']) assert.equal(levelFromTitle(v), null);
  assert.equal(levelFromTitle('Engineer '.repeat(1000)), null);
});

test('levelDistance', () => {
  assert.deepEqual(LEVELS, ['intern', 'junior', 'mid', 'senior', 'staff', 'principal']);
  assert.equal(levelDistance('mid', 'mid'), 0);
  assert.equal(levelDistance('intern', 'principal'), 5);
  assert.equal(levelDistance('principal', 'intern'), 5);
  assert.equal(levelDistance('manager', 'staff'), 0);
  assert.equal(levelDistance('manager', 'junior'), 3);
});

test('levelFromYears boundaries', () => {
  const at = [[0, 'junior'], [1.9, 'junior'], [2, 'mid'], [4.9, 'mid'], [5, 'senior'], [8.9, 'senior'], [9, 'staff'], [20, 'staff']];
  for (const [years, level] of at) assert.equal(levelFromYears(years), level, String(years));
});
