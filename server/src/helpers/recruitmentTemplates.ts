/**
 * Built-in application templates. Source: ops/dennis-orders/20261220-REC1-freelancer-template.md
 * (Dasun, 2026-12-20). `[Company Name]` is replaced with the company's display name.
 */
import type { FormOption, FormQuestion, FormSchema, QuestionType } from './recruitment'

export const TEMPLATES = [
  { key: 'freelancer_lk', name: 'Freelancer registration (Sri Lanka)' },
] as const
export type TemplateKey = (typeof TEMPLATES)[number]['key']

const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'opt'

function options(labels: string[], endOn: Record<string, string> = {}): FormOption[] {
  const used = new Set<string>()
  return labels.map(label => {
    let id = slug(label)
    while (used.has(id)) id += '_'
    used.add(id)
    return endOn[label] ? { id, label, endMessage: endOn[label] } : { id, label }
  })
}

type Q = Omit<FormQuestion, 'id' | 'options'> & { options?: string[]; endOn?: Record<string, string> }
function q(type: QuestionType, label: string, extra: Partial<Q> = {}): Q {
  return { type, label, ...extra }
}

const DISTRICTS = ['Ampara', 'Anuradhapura', 'Badulla', 'Batticaloa', 'Colombo', 'Galle', 'Gampaha', 'Hambantota', 'Jaffna', 'Kalutara', 'Kandy', 'Kegalle', 'Kilinochchi', 'Kurunegala', 'Mannar', 'Matale', 'Matara', 'Monaragala', 'Mullaitivu', 'Nuwara Eliya', 'Polonnaruwa', 'Puttalam', 'Ratnapura', 'Trincomalee', 'Vavuniya']
const ROLES = ['Backend developer', 'Frontend developer', 'Full-stack developer', 'Mobile app developer', 'UI/UX designer', 'QA / Tester', 'DevOps / Cloud engineer', 'Database administrator', 'Business analyst', 'Technical writer', 'Other']
const ALWAYS = ['Always', 'Sometimes', 'Never']
const YES_NO = ['Yes', 'No']

export function freelancerTemplate(companyName: string) {
  const company = companyName.trim() || 'our company'
  const ineligible = 'Thank you for your interest. Registration is limited to individual Sri Lankan freelancers aged 18 or over who live in Sri Lanka.'
  const stopOnNo = { No: ineligible }
  const sections: Array<{ title: string; description?: string; questions: Q[] }> = [
    {
      title: 'Eligibility',
      questions: [
        q('choice', 'I am registering as an individual freelancer (not as a team, company or agency).', { required: true, options: YES_NO, endOn: stopOnNo }),
        q('choice', 'I am a Sri Lankan citizen.', { required: true, options: YES_NO, endOn: stopOnNo }),
        q('choice', 'I am currently living in Sri Lanka.', { required: true, options: YES_NO, endOn: stopOnNo }),
        q('choice', 'I am 18 years of age or older.', { required: true, options: YES_NO, endOn: stopOnNo }),
      ],
    },
    {
      title: 'Personal Details',
      questions: [
        q('short', 'Full name (as in NIC)', { required: true, listRole: 'name' }),
        q('short', 'Preferred name'),
        q('lk_nic', 'NIC number', { required: true, unique: true, sensitive: true }),
        q('date', 'Date of birth', { required: true, sensitive: true }),
        q('choice', 'Gender', { options: ['Male', 'Female', 'Prefer not to say'] }),
        q('email', 'Email address', { required: true, listRole: 'email' }),
        q('lk_mobile', 'Mobile number', { required: true, listRole: 'phone' }),
        q('short', 'WhatsApp number'),
        q('dropdown', 'District of residence', { required: true, options: DISTRICTS, listRole: 'extra' }),
        q('short', 'Nearest city / town'),
        q('short', 'LinkedIn profile URL'),
      ],
    },
    {
      title: 'Education Qualifications',
      questions: [
        q('dropdown', 'Highest educational qualification', { required: true, options: ['G.C.E. O/L', 'G.C.E. A/L', 'Certificate course', 'Diploma', 'Higher Diploma (HND)', "Bachelor's degree", 'Postgraduate Diploma', "Master's degree", 'PhD', 'Self-taught, no formal qualification'] }),
        q('short', 'Field of study / Degree title', { required: true, help: 'e.g. BSc in Information Technology' }),
        q('short', 'Institution / University', { required: true }),
        q('number', 'Year of completion (or expected year)', { required: true, min: 1950, max: 2100 }),
        q('short', 'Result / Class / GPA'),
        q('choice', 'Are you currently a student?', { required: true, options: ['Yes, full-time', 'Yes, part-time', 'No'] }),
        q('paragraph', 'Other qualifications (diplomas, short courses, e.g. NVQ, ICT courses)', { help: 'Course name, institute, year' }),
        q('paragraph', 'Professional certifications (e.g. AWS, Azure, Google, Oracle, Scrum, ISTQB)', { help: 'Name, issuing body, year' }),
        q('file', 'Upload certificates (highest qualification at least)', { maxFiles: 5, maxMb: 10, accept: ['pdf', 'image'] }),
      ],
    },
    {
      title: 'Role and Skills',
      questions: [
        q('dropdown', 'Primary role', { required: true, options: ROLES, listRole: 'extra' }),
        q('dropdown', 'Secondary role', { options: ROLES }),
        q('choice', 'Total years of professional experience', { required: true, options: ['Less than 1', '1-2', '3-5', '6-10', '10+'] }),
        q('checkboxes', 'Programming languages and frameworks', { required: true, options: ['JavaScript', 'TypeScript', 'React', 'Next.js', 'Vue', 'Angular', 'Node.js', 'Express', 'NestJS', 'PHP', 'Laravel', 'Python', 'Django', 'Flask', 'Java', 'Spring Boot', 'C#', '.NET', 'Go', 'Ruby on Rails', 'Flutter', 'React Native', 'Kotlin', 'Swift', 'Other'] }),
        q('choice', 'Skill level in your main technology', { required: true, options: ['Beginner', 'Intermediate', 'Advanced', 'Expert'] }),
        q('checkboxes', 'Databases', { options: ['MySQL', 'PostgreSQL', 'MongoDB', 'SQL Server', 'Oracle', 'Firebase', 'Redis', 'Other'] }),
        q('checkboxes', 'Cloud and DevOps', { options: ['AWS', 'Azure', 'Google Cloud', 'Docker', 'Kubernetes', 'CI/CD', 'Linux administration', 'Nginx/Apache', 'None'] }),
        q('checkboxes', 'Design tools', { options: ['Figma', 'Adobe XD', 'Photoshop', 'Illustrator', 'Canva', 'None'] }),
        q('checkboxes', 'Testing skills', { options: ['Manual testing', 'Automation (Selenium/Cypress/Playwright)', 'API testing (Postman)', 'Performance testing', 'None'] }),
        q('short', 'Other tools (Git/GitHub, Jira, Trello, etc.)'),
        q('paragraph', 'Other skills not listed above'),
      ],
    },
    {
      title: 'Experience and Portfolio',
      questions: [
        q('choice', 'Employment status', { required: true, options: ['Full-time employed', 'Part-time employed', 'Full-time freelancer', 'Student', 'Unemployed'] }),
        q('choice', 'Years of freelance experience', { options: ['None', 'Less than 1', '1-3', '3+'] }),
        q('checkboxes', 'Types of systems you have built', { options: ['Corporate website', 'E-commerce', 'ERP / Inventory / POS', 'LMS / E-learning', 'Booking system', 'CRM', 'Mobile app backend', 'Dashboard / Reporting', 'API / Integrations', 'Other'] }),
        q('checkboxes', 'Industries you have worked in', { options: ['Finance / Insurance', 'Education', 'Healthcare', 'Retail / E-commerce', 'Logistics', 'Government', 'Hospitality', 'Manufacturing', 'Other'] }),
        q('short', 'Portfolio / GitHub / Behance link', { required: true }),
        q('paragraph', 'Best project 1: name, your role, technologies, link', { required: true }),
        q('paragraph', 'Best project 2'),
        q('paragraph', 'Best project 3'),
        q('file', 'Upload CV', { required: true, maxFiles: 1, maxMb: 10, accept: ['pdf'] }),
        q('paragraph', 'Reference (name, relationship, contact)'),
      ],
    },
    {
      title: 'Availability and Communication',
      questions: [
        q('choice', 'Availability', { required: true, options: ['Full-time', 'Part-time (weekdays)', 'Weekends only', 'Project basis'] }),
        q('choice', 'Hours per week you can commit', { required: true, options: ['Under 10', '10-20', '20-40', '40+'] }),
        q('date', 'Earliest start date'),
        q('choice', 'Can you work on urgent projects with short deadlines?', { required: true, options: ['Yes', 'Sometimes', 'No'] }),
        q('choice', 'Are you available for calls/meetings during Sri Lankan business hours (9am-5pm)?', { required: true, options: ['Yes', 'Partly', 'No'] }),
        q('checkboxes', 'Preferred communication channels', { options: ['WhatsApp', 'Email', 'Phone call', 'Zoom / Google Meet', 'Slack / Teams'] }),
        q('choice', 'English proficiency', { required: true, options: ['Basic', 'Good', 'Fluent'] }),
        q('choice', 'Do you have a reliable laptop and internet connection (with backup power / data)?', { required: true, options: YES_NO }),
      ],
    },
    {
      title: 'Rates and Payment',
      description: "We don't collect bank account numbers here. We'll ask for them only after approval.",
      questions: [
        q('checkboxes', 'Preferred pricing model', { required: true, options: ['Hourly', 'Daily', 'Fixed price per project', 'Monthly retainer'] }),
        q('short', 'Expected rate in LKR (state per hour / day / month)', { required: true }),
        q('short', 'Minimum project value you accept'),
        q('choice', 'Preferred payment method', { required: true, options: ['Bank transfer', 'Cheque', 'Other'] }),
        q('choice', 'Are you registered for tax (TIN) or able to issue invoices?', { options: ['Yes', 'No', 'Not sure'] }),
      ],
    },
    {
      title: 'Work Practices',
      questions: [
        q('choice', 'Do you use Git and pull requests in your work?', { required: true, options: ALWAYS }),
        q('choice', 'Do you write documentation (README, API docs, user guides)?', { required: true, options: ALWAYS }),
        q('choice', 'Do you write tests for your code?', { options: ALWAYS }),
        q('choice', 'Have you deployed applications to a live server?', { options: ['Yes, regularly', 'A few times', 'Never'] }),
        q('choice', 'Have you worked in Agile / Scrum teams?', { options: YES_NO }),
        q('paragraph', 'If you foresee a delay on a project, what would you do?', { required: true }),
        q('paragraph', 'Briefly describe a challenging technical problem you solved.'),
      ],
    },
    {
      title: 'Legal and Consent',
      questions: [
        q('choice', 'Are you currently bound by a contract or employment terms that restrict freelance work or create a conflict of interest?', { required: true, options: YES_NO }),
        q('choice', 'Are you willing to sign a Non-Disclosure Agreement (NDA)?', { required: true, options: YES_NO }),
        q('choice', 'Do you agree that all work delivered for our projects will be owned by the company/client (IP transfer)?', { required: true, options: YES_NO }),
        q('file', 'Upload a copy of your NIC (front and back)', { required: true, maxFiles: 2, maxMb: 10, accept: ['pdf', 'image'], sensitive: true }),
        q('choice', 'Are you willing to complete a short paid or unpaid test task if shortlisted?', { required: true, options: YES_NO }),
        q('consent', 'I confirm that the information provided is true and accurate.', { required: true }),
        q('consent', `I consent to ${company} collecting and storing my personal data (including NIC and certificates) for freelancer registration and project allocation, in line with Sri Lanka's Personal Data Protection Act.`, { required: true }),
      ],
    },
    {
      title: 'Additional Information',
      questions: [
        q('paragraph', 'Project types you prefer'),
        q('paragraph', 'Project types you will not work on'),
        q('dropdown', 'How did you hear about us?', { options: ['Facebook', 'LinkedIn', 'Friend or colleague', 'Job portal', 'Other'] }),
        q('paragraph', 'Anything else you would like us to know'),
      ],
    },
  ]
  const schema: FormSchema = {
    sections: sections.map((s, si) => ({
      id: `s${si + 1}`,
      title: s.title,
      ...(s.description ? { description: s.description } : {}),
      questions: s.questions.map((x, qi) => {
        const { options: labels, endOn, ...rest } = x
        return { ...rest, id: `q${si + 1}_${qi + 1}`, ...(labels ? { options: options(labels, endOn) } : {}) } as FormQuestion
      }),
    })),
  }
  return {
    title: `Freelancer Registration – ${company}`,
    description: 'Thank you for your interest in joining our freelancer network. This form is for individual freelancers based in Sri Lanka. Please fill in all required fields accurately. Only shortlisted applicants will be contacted.',
    closingMessage: 'Thank you. Your application has been received. Only shortlisted applicants will be contacted.',
    schema,
  }
}

export function buildTemplate(key: string, companyName: string) {
  if (key === 'freelancer_lk') return freelancerTemplate(companyName)
  return null
}
