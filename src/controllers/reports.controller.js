const { Op } = require('sequelize');
const { Client, HealthHistory, Issue, Invoice, Interaction, Meeting, Alert, User } = require('../models');
const { getClientScopeWhere } = require('../middleware/scope');
const apiResponse = require('../utils/apiResponse');

async function weekly(req, res, next) {
  try {
    const since = new Date(Date.now() - 7 * 86400000);
    const clients = await Client.findAll({ where: getClientScopeWhere(req.user, 'id') });
    const ids = clients.map((c) => c.id);
    const idIn = ids.length ? { [Op.in]: ids } : { [Op.in]: [-1] };

    const [interactionsLogged, completedMeetings, missedMeetings, openedIssues, resolvedIssues, newAlerts, paidInvoices] =
      await Promise.all([
        Interaction.count({ where: { clientId: idIn, occurredAt: { [Op.gte]: since } } }),
        Meeting.count({ where: { clientId: idIn, status: 'completed', updatedAt: { [Op.gte]: since } } }),
        Meeting.count({ where: { clientId: idIn, status: 'no_show', updatedAt: { [Op.gte]: since } } }),
        Issue.count({ where: { clientId: idIn, createdAt: { [Op.gte]: since } } }),
        Issue.count({ where: { clientId: idIn, resolvedAt: { [Op.gte]: since } } }),
        Alert.count({ where: { clientId: idIn, createdAt: { [Op.gte]: since } } }),
        Invoice.findAll({ where: { clientId: idIn, status: 'paid', paidAt: { [Op.gte]: since } } }),
      ]);

    const healthy = clients.filter((c) => c.healthScore >= 75).length;
    const needsAttention = clients.filter((c) => c.healthScore >= 50 && c.healthScore < 75).length;
    const atRisk = clients.filter((c) => c.healthScore < 50).length;
    const amountCollected = Number(paidInvoices.reduce((s, i) => s + Number(i.amountPaid || 0), 0).toFixed(2));

    return apiResponse.success(res, {
      interactionsLogged,
      meetings: { completed: completedMeetings, missed: missedMeetings },
      issues: { opened: openedIssues, resolved: resolvedIssues },
      newAlerts,
      clients: { healthy, needsAttention, atRisk },
      invoicesPaidCount: paidInvoices.length,
      amountCollected,
    });
  } catch (err) {
    return next(err);
  }
}

async function managerPerformance(req, res, next) {
  try {
    const whereUser = { role: { [Op.in]: ['admin', 'manager', 'account_manager'] }, isActive: true };
    if (req.user.role !== 'admin') whereUser.id = req.user.id;

    const managers = await User.findAll({ where: whereUser, attributes: ['id', 'name'] });
    const rows = await Promise.all(
      managers.map(async (m) => {
        const owned = await Client.findAll({ where: { ownerId: m.id } });
        const ids = owned.map((c) => c.id);
        const idIn = ids.length ? { [Op.in]: ids } : { [Op.in]: [-1] };

        const [openAlerts, openIssues, slaBreaches, overdueInvoices] = await Promise.all([
          Alert.count({ where: { clientId: idIn, status: 'open' } }),
          Issue.count({ where: { clientId: idIn, status: { [Op.in]: ['open', 'in_progress', 'waiting_client'] } } }),
          Issue.count({ where: { clientId: idIn, slaBreached: true } }),
          Invoice.count({ where: { clientId: idIn, status: 'overdue' } }),
        ]);

        const avgHealth = owned.length
          ? Math.round(owned.reduce((s, c) => s + Number(c.healthScore || 0), 0) / owned.length)
          : 0;

        return {
          managerId: m.id,
          name: m.name,
          clients: owned.length,
          averageHealthScore: avgHealth,
          atRiskClients: owned.filter((c) => c.healthScore < 50).length,
          openAlerts,
          openIssues,
          slaBreaches,
          overdueInvoices,
        };
      })
    );

    return apiResponse.success(res, rows);
  } catch (err) {
    return next(err);
  }
}

async function healthTrends(req, res, next) {
  try {
    const clients = await Client.findAll({ where: getClientScopeWhere(req.user, 'id'), attributes: ['id', 'companyName'] });
    const ids = clients.map((c) => c.id);
    const history = await HealthHistory.findAll({
      where: { clientId: { [Op.in]: ids.length ? ids : [-1] } },
      order: [['recordedAt', 'DESC']],
      limit: 100,
    });
    return apiResponse.success(res, history);
  } catch (err) {
    return next(err);
  }
}

async function slaCompliance(req, res, next) {
  try {
    const clients = await Client.findAll({ where: getClientScopeWhere(req.user, 'id'), attributes: ['id'] });
    const ids = clients.map((c) => c.id);
    const issues = await Issue.findAll({ where: { clientId: { [Op.in]: ids.length ? ids : [-1] } } });

    const total = issues.length;
    const breached = issues.filter((i) => i.slaBreached).length;
    const complianceRatePct = total > 0 ? Number((((total - breached) / total) * 100).toFixed(2)) : 100;

    return apiResponse.success(res, { totalIssues: total, breached, withinSla: total - breached, complianceRatePct });
  } catch (err) {
    return next(err);
  }
}

async function revenue(req, res, next) {
  try {
    const clients = await Client.findAll({ where: getClientScopeWhere(req.user, 'id'), attributes: ['id', 'mrr', 'country'] });
    const ids = clients.map((c) => c.id);
    const invoices = await Invoice.findAll({ where: { clientId: { [Op.in]: ids.length ? ids : [-1] } } });

    const totalMrr = Number(clients.reduce((s, c) => s + Number(c.mrr || 0), 0).toFixed(2));
    const totalInvoiced = Number(invoices.reduce((s, i) => s + Number(i.amount || 0), 0).toFixed(2));
    const totalCollected = Number(invoices.reduce((s, i) => s + Number(i.amountPaid || 0), 0).toFixed(2));

    return apiResponse.success(res, { totalMrr, projectedArr: Number((totalMrr * 12).toFixed(2)), totalInvoiced, totalCollected });
  } catch (err) {
    return next(err);
  }
}

module.exports = { weekly, managerPerformance, healthTrends, slaCompliance, revenue };
