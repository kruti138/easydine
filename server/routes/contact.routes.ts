import { Router } from 'express';
import { contactSubmission, sendContactEmail } from '../services/contact-email.ts';

const router = Router();
router.post('/', async (req, res) => {
  const parsed = contactSubmission.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'Please check the contact form fields.' }); return; }
  try {
    await sendContactEmail(parsed.data);
    res.json({ sent: true });
  } catch {
    res.status(503).json({ error: 'Your message could not be sent. Please try again.' });
  }
});

export default router;
