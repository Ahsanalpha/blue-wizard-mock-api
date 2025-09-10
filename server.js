// src/server.js
const express = require("express");
const dotenv = require("dotenv");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const { PrismaClient } = require("@prisma/client");

dotenv.config();
const prisma = new PrismaClient();
const app = express();
app.use(express.json());

const JWT_SECRET = process.env.JWT_SECRET || "dev_secret_change_me";

// Auth helpers
async function createToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "8h" });
}
function verifyToken(token) {
  return jwt.verify(token, JWT_SECRET);
}

// Simple auth middleware
function authMiddleware(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth) return res.status(401).json({ error: "Missing Authorization header" });
  const token = auth.split(" ")[1];
  if (!token) return res.status(401).json({ error: "Missing token" });
  try {
    req.user = verifyToken(token);
    return next();
  } catch (err) {
    return res.status(401).json({ error: "Invalid token" });
  }
}

// withTenant: runs fn either with global prisma (backoffice) or inside transaction with SET LOCAL
async function withTenant(req, res, fn) {
  const role = req.user?.role;
  if (!role) return res.status(401).json({ error: "Unauthorized" });

  try {
    if (role === "backoffice") {
      // Super admin uses the global prisma client (no tenant isolation)
      return await fn(prisma);
    }

    const tenantId = req.user?.tenantId;
    if (!tenantId) {
      return res.status(400).json({ error: "tenantId missing in token" });
    }

    return await prisma.$transaction(async (tx) => {
      // ✅ Set session variable for RLS inside the same transaction
      await tx.$executeRawUnsafe(`SET app.tenant_id = '${tenantId}'`);

      // Pass the transaction client to fn so all queries share the tenant context
      return await fn(tx);
    });
  } catch (err) {
    console.error("withTenant error", err);
    if (!res.headersSent) {
      res.status(500).json({ error: "server_error" });
    }
    throw err;
  }
}


// ---------- AUTH ENDPOINTS ----------
// LOGIN: returns JWT
app.post("/auth/login", async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: "email & password required" });

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) return res.status(401).json({ error: "Invalid credentials" });

  const ok = await bcrypt.compare(password, user.password);
  if (!ok) return res.status(401).json({ error: "Invalid credentials" });

  // Build token payload (include tenantId and plumberId if present)
  const payload = {
    userId: user.userId,
    role: user.role,
    tenantId: user.tenantId || null,
    plumberId: user.plumberId || null
  };
  const token = await createToken(payload);
  res.json({ token, user: { userId: user.userId, email: user.email, role: user.role, tenantId: user.tenantId } });
});

// Backoffice route to create a tenant and an initial tenant_admin user
app.post("/api/v1/backoffice/tenants", authMiddleware, async (req, res) => {
  if (req.user.role !== "backoffice") return res.status(403).json({ error: "Forbidden" });
  const { companyName, contactPerson, contactEmail, contactPhone, subscriptionPlan, adminEmail, adminPassword } = req.body;
  if (!companyName || !adminEmail || !adminPassword) return res.status(400).json({ error: "Missing fields" });

  // create tenant
  const tenant = await prisma.tenant.create({
    data: { companyName, contactPerson, contactEmail, contactPhone, subscriptionPlan }
  });

  // create tenant admin user (belongs to tenant)
  const hashed = await bcrypt.hash(adminPassword, 10);
  const adminUser = await prisma.user.create({
    data: {
      email: adminEmail,
      password: hashed,
      role: "tenant_admin",
      tenantId: tenant.tenantId
    }
  });

  res.status(201).json({ tenant, adminUser });
});

// Backoffice-only: create backoffice user (for initial setup). You should run this once.
app.post("/api/v1/backoffice/users", async (req, res) => {
  // Protect this route in production (or create via seed)
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: "Missing fields" });
  const hashed = await bcrypt.hash(password, 10);
  const user = await prisma.user.create({ data: { email, password: hashed, role: "backoffice" } });
  res.status(201).json({ userId: user.userId, email: user.email });
});

// Create plumber (tenant_admin)
app.post("/api/v1/admin/plumbers", authMiddleware, async (req, res) => {
  if (!["tenant_admin"].includes(req.user.role)) return res.status(403).json({ error: "Forbidden" });

  await withTenant(req, res, async (db) => {
    const { name, phone, email, skills } = req.body;
    const pl = await db.plumber.create({
      data: { name, phone, email, skills: skills || [] }
    });
    // Optionally create a User for plumber to log in
    if (email) {
      const hashed = await bcrypt.hash("plumber_password", 10); // change in production
      const u = await db.user.create({
        data: { email, password: hashed, role: "plumber", tenantId: req.user.tenantId, plumberId: pl.plumberId }
      });
      // return both records
      res.status(201).json({ plumber: pl, user: { userId: u.userId, email: u.email } });
      return;
    }
    res.status(201).json(pl);
  });
});

// Tenant admin: create customer
app.post("/api/v1/admin/customers", authMiddleware, async (req, res) => {
  if (!["tenant_admin"].includes(req.user.role)) return res.status(403).json({ error: "Forbidden" });

  await withTenant(req, res, async (db) => {
    const { name, phone, email, address } = req.body;
    const c = await db.customer.create({ data: { name, phone, email, address }});
    res.status(201).json(c);
  });
});

// Tenant admin: create a job (can be called by AI receptionist)
app.post("/api/v1/admin/jobs", authMiddleware, async (req, res) => {
  if (!["tenant_admin", "backoffice"].includes(req.user.role)) return res.status(403).json({ error: "Forbidden" });

  await withTenant(req, res, async (db) => {
    const { customerId, plumberId, description, serviceType, scheduledTime, price } = req.body;
    const job = await db.job.create({
      data: { customerId, plumberId, description, serviceType, scheduledTime: scheduledTime ? new Date(scheduledTime) : null, price }
    });
    res.status(201).json(job);
  });
});

// Plumber: list assigned jobs
app.get("/api/v1/plumber/jobs", authMiddleware, async (req, res) => {
  if (req.user.role !== "plumber") return res.status(403).json({ error: "Forbidden" });
  await withTenant(req, res, async (db) => {
    const jobs = await db.job.findMany({ where: { plumberId: req.user.plumberId }, include: { customer: true }});
    res.json(jobs);
  });
});

// Plumber: patch job status (only own)
app.patch("/api/v1/plumber/jobs/:jobId/status", authMiddleware, async (req, res) => {
  if (req.user.role !== "plumber") return res.status(403).json({ error: "Forbidden" });
  await withTenant(req, res, async (db) => {
    const { jobId } = req.params;
    const { status } = req.body;
    const updated = await db.job.updateMany({ where: { jobId, plumberId: req.user.plumberId }, data: { status }});
    if (updated.count === 0) return res.status(404).json({ error: "Not found or not assigned to you" });
    const j = await db.job.findUnique({ where: { jobId }});
    res.json(j);
  });
});

// Start server
const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`Server up on http://localhost:${PORT}`));
