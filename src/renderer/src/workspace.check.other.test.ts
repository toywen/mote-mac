import { verify } from './workspace.check'

verify([
  'another window renames the open note while you type',
  'switch notes and close the window while you type',
  'open a note again after a link put the cursor in it',
  'you type twice, and a write may fail with a disk error'
])
