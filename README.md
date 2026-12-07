ASVIRO CBT MODE — Multi-Institute Examination SaaS
​"One Examination Platform. Every Institute. Every Exam."
​1. Zero-Budget Pilot Architecture
​Frontend: Vanilla HTML5, CSS3, ES Modules on Cloudflare Pages (Free)
​Authentication: Firebase Authentication (Email/Password + Server Custom Claims)
​Database: Cloud Firestore (Spark Free Plan)
​Trusted Backend: Cloudflare Workers (Free) (workers/cbt-worker.js) using native Web Crypto API (crypto.subtle) and Google REST APIs.
​2. Capacity & Free-Tier Honesty
​Target Scale: 20 institutes, 100–300 students/institute (2,000–6,000 registered users).
​Initial Pilot: 2–3 institutes, 30–50 students each.
​Free-Tier Quotas:
​Firestore Spark: 50,000 reads/day, 20,000 writes/day, 1 GiB storage.
​Cloudflare Workers Free: 100,000 requests/day.
​Important: Registered users are not the same as simultaneous exam takers. Before running large simultaneous exams (>100 concurrent students), perform load testing and upgrade Firebase to the Blaze plan if needed.
​3. Backup & Recovery Strategy (Free Pilot)
​1. Weekly Critical Export: Export institutes, users, tests, questions, answerKeys, and results using Firebase Console or a scheduled Google Cloud Storage export once on Blaze.
​2. Pre-Test Verification: Before major mock tests, verify that tests/{testId}, questions/{testId}, and answerKeys/{testId} all exist with matching question counts.
​3. Separate Environments: Create a second Firebase project (asviro-cbt-staging) when testing schema or security rule changes.
