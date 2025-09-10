// src/seed.js
const bcrypt = require("bcryptjs");
const { PrismaClient } = require("@prisma/client");
const prisma = new PrismaClient();

async function main() {
  // backoffice
  const boPass = await bcrypt.hash("backoffice123", 10);
  const backoffice = await prisma.user.upsert({
    where: { email: "backoffice@example.com" },
    update: {},
    create: { email: "backoffice@example.com", password: boPass, role: "backoffice" }
  });
  console.log("Backoffice user:", backoffice.email);

  // demo tenant
  const tenant = await prisma.tenant.create({
    data: { companyName: "FixIt Plumbing", contactPerson: "John Owner", contactEmail: "owner@fixit.com" }
  });
  console.log("Tenant created:", tenant.tenantId);

  // tenant admin
  const taPass = await bcrypt.hash("tenantadmin123", 10);
  const tenantAdmin = await prisma.user.create({
    data: { email: "admin@fixit.com", password: taPass, role: "tenant_admin", tenantId: tenant.tenantId }
  });
  console.log("Tenant admin created:", tenantAdmin.email);

  // plumber
  const plumber = await prisma.plumber.create({
    data: { tenantId: tenant.tenantId, name: "Mike Plumber", phone: "+1234567890", email: "mike@fixit.com", skills: ["drain","repair"] }
  });
  const pPass = await bcrypt.hash("plumber123", 10);
  await prisma.user.create({ data: { email: "mike@fixit.com", password: pPass, role: "plumber", plumberId: plumber.plumberId, tenantId: tenant.tenantId }});
  console.log("Plumber created:", plumber.plumberId);

  // customer
  const cust = await prisma.customer.create({ data: { tenantId: tenant.tenantId, name: "Alice Customer", phone: "+14770001111", email: "alice@example.com", address: "123 Main St" } });
  console.log("Customer created:", cust.customerId);

  // job and payment
  const job = await prisma.job.create({ data: { tenantId: tenant.tenantId, plumberId: plumber.plumberId, customerId: cust.customerId, description: "Leak", serviceType: "repair", price: 120 }});
  await prisma.payment.create({ data: { tenantId: tenant.tenantId, jobId: job.jobId, amount: 120, method: "card", status: "paid" }});
  console.log("Seed job/payment done.");
}

main()
  .catch(e => { console.error(e); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); });
