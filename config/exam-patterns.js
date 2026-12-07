export const EXAM_PATTERNS = {
  CUET: {
    code: 'CUET',
    version: '2026.1',
    name: 'CUET (UG) — Common University Entrance Test',
    shortName: 'CUET UG',
    defaultDurationMinutes: 45,
    defaultPositiveMarks: 5,
    defaultNegativeMarks: 1,
    allowSectionSwitch: true,
    subjects: [
      'Physics',
      'Chemistry',
      'Mathematics',
      'Biology',
      'Accountancy',
      'Economics',
      'Business Studies',
      'History',
      'Political Science',
      'Geography',
      'English Language',
      'General Test'
    ],
    difficulties: ['Easy', 'Medium', 'Hard']
  },
  NEET: {
    code: 'NEET',
    version: '2026.1',
    name: 'NEET (UG) — National Eligibility cum Entrance Test',
    shortName: 'NEET UG',
    defaultDurationMinutes: 200,
    defaultPositiveMarks: 4,
    defaultNegativeMarks: 1,
    allowSectionSwitch: true,
    subjects: [
      'Physics',
      'Chemistry',
      'Botany',
      'Zoology'
    ],
    difficulties: ['Easy', 'Medium', 'Hard']
  },
  JEE: {
    code: 'JEE',
    version: '2026.1',
    name: 'JEE Main — Joint Entrance Examination',
    shortName: 'JEE Main',
    defaultDurationMinutes: 180,
    defaultPositiveMarks: 4,
    defaultNegativeMarks: 1,
    allowSectionSwitch: true,
    subjects: [
      'Physics',
      'Chemistry',
      'Mathematics'
    ],
    difficulties: ['Easy', 'Medium', 'Hard']
  }
};

export function getExamPattern(examType) {
  return EXAM_PATTERNS[examType] || EXAM_PATTERNS.CUET;
}

export function getAllExamTypes() {
  return Object.keys(EXAM_PATTERNS);
}
```
