const { Op } = require('sequelize');
const { Client, Holiday, Meeting } = require('../models');
const { canAccessClient, getClientScopeWhere } = require('../middleware/scope');
const { findAvailableSlots } = require('../services/slotFinder.service');
const { toClientTimezone, isWithinBusinessHours } = require('../utils/timezone');
const apiResponse = require('../utils/apiResponse');

async function worldClock(req, res, next) {
  try {
    const now = new Date();
    const clients = await Client.findAll({
      where: getClientScopeWhere(req.user, 'id'),
      attributes: ['id', 'companyName', 'timezone', 'countryCode'],
      order: [['companyName', 'ASC']],
    });

    let reachableNow = 0;
    let outsideHours = 0;
    const mapped = clients.map((c) => {
      const tz = c.timezone || 'UTC';
      const inWorkingHours = isWithinBusinessHours(now, tz);
      if (inWorkingHours) reachableNow += 1;
      else outsideHours += 1;
      const local = toClientTimezone(now, tz);
      return {
        clientId: c.id,
        companyName: c.companyName,
        countryCode: c.countryCode,
        timezone: tz,
        localTime: local.time,
        inWorkingHours,
      };
    });

    return apiResponse.success(res, { reachableNow, outsideHours, clients: mapped });
  } catch (err) {
    return next(err);
  }
}

async function getSlots(req, res, next) {
  try {
    const { clientId, managerTimezone, daysAhead = 5 } = req.body;
    const client = await Client.findByPk(clientId);
    if (!client) return apiResponse.error(res, 'Client not found', 404, 'NOT_FOUND');
    if (!canAccessClient(req.user, client)) return apiResponse.error(res, 'Forbidden', 403, 'FORBIDDEN');

    const now = new Date();
    const endWindow = new Date(now.getTime() + (daysAhead + 2) * 86400000);

    const [holidays, existingMeetings] = await Promise.all([
      Holiday.findAll({
        where: {
          countryCode: { [Op.in]: [client.countryCode, 'IN'] },
        },
      }),
      Meeting.findAll({
        where: {
          status: 'scheduled',
          startTimeUtc: { [Op.between]: [now, endWindow] },
          [Op.or]: [{ organizerId: req.user.id }, { clientId: client.id }],
        },
      }),
    ]);

    const result = findAvailableSlots({
      managerTimezone: managerTimezone || req.user.timezone || 'Asia/Kolkata',
      clientTimezone: client.timezone,
      startDate: now,
      daysAhead,
      holidays: holidays.map((h) => h.toJSON()),
      existingMeetings: existingMeetings.map((m) => m.toJSON()),
    });

    return apiResponse.success(res, {
      client: { id: client.id, companyName: client.companyName, timezone: client.timezone },
      ...result,
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = { worldClock, getSlots };
