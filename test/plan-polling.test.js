const { test } = require('node:test')
const assert = require('node:assert/strict')
const api = require('../src/api')
const actions = require('../src/actions')
const variables = require('../src/variables')
const plan = (id, type, dates = 'January 3') => ({
	id,
	attributes: { dates, title: 'Test service' },
	relationships: { service_type: { data: { id: type } } },
})
function instance() {
	const i = {
		...api,
		...actions,
		...variables,
		config: {
			polling: true,
			pollingRate: 1000,
			servicetypeid: '',
			servicetypeid_polling: '',
		},
		lastPlanId: '11',
		lastServiceTypeId: '1',
		scheduledPeople: [],
		planItemNoteCategories: [],
		currentState: {
			internal: {
				services: [{ id: '1', attributes: { name: 'Worship' } }],
				plans: [plan('11', '1')],
				plans_list: [{ id: '11', label: 'Current', serviceTypeId: '1' }],
				services_list: [{ id: '1', label: 'Worship' }],
				services_withorg_list: [{ id: '0', label: 'All' }],
			},
			dynamicVariables: { plan_currentitem: 'Old item' },
		},
		CHOICES_POSITIONS: [{ id: 'scheduled_no_people', label: 'No people scheduled' }],
		CHOICES_TEAMS: [{ id: 'scheduled_no_teams', label: 'No teams scheduled' }],
		logs: [],
		calls: [],
		timeline: [],
		updateStatus() {},
		log(level, message) {
			this.logs.push([level, message])
		},
		setActionDefinitions(d) {
			this.actionDefs = d
		},
		setVariableDefinitions(d) {
			this.variableDefs = d
		},
		setVariableValues(v) {
			this.values = v
		},
		initFeedbacks() {},
		initPresets() {},
		checkFeedbacks() {},
		stopInterval() {
			this.timeline.push('stop')
		},
		startInterval() {
			this.timeline.push(this.isRosterOnlyPlan() ? 'roster' : 'normal')
		},
		getTeamPositions() {
			this.timeline.push('roster request')
		},
		async parseVariablesInString(v) {
			return v
		},
		async doRest(method, url) {
			this.calls.push({ method, url })
			assert.equal(method, 'GET')
			return { data: plan('9', '1', 'December 27') }
		},
	}
	i.initActions()
	i.initVariables()
	i.checkVariables()
	return i
}
test('explicit past plan selection works without a cached upcoming plan', async () => {
	const i = instance()
	await i.actionDefs.setPlanIdForPolling_specific.callback({
		options: { planid: '9', servicetypeid: '1', rosterOnly: true },
	})
	assert.equal(i.lastPlanId, '9')
	assert.equal(i.lastServiceTypeId, '1')
	assert.equal(i.values.last_plan_name, 'December 27')
	assert.equal(i.values.last_servicetype_name, 'Worship')
	assert.equal(i.values.plan_currentitem, '')
	assert.equal(i.isRosterOnlyPlan(), true)
	assert.deepEqual(i.timeline, ['stop', 'roster request', 'roster'])
	assert.equal(i.calls[0].url, 'https://api.planningcenteronline.com/services/v2/service_types/1/plans/9')
})
test('failed and mismatched requests never replace active plan or stop polling', async () => {
	const i = instance()
	await assert.rejects(i.selectPlanForPolling('9', ''), /valid plan ID/)
	await assert.rejects(i.selectPlanForPolling('bad', '1'), /valid plan ID/)
	i.doRest = async () => {
		throw Error('404')
	}
	await assert.rejects(i.selectPlanForPolling('9', '1'), /404/)
	i.doRest = async () => ({ data: plan('9', '2') })
	await assert.rejects(i.selectPlanForPolling('9', '1'), /requested plan/)
	assert.equal(i.lastPlanId, '11')
	assert.equal(i.lastServiceTypeId, '1')
	assert.deepEqual(i.timeline, [])
})
test('configured type fallback, second selection supersedes in-flight request', async () => {
	const i = instance()
	i.config.servicetypeid = '1'
	let resolve
	i.doRest = async (method, url) => (url.endsWith('/9') ? new Promise((r) => (resolve = r)) : { data: plan('8', '1') })
	const first = i.selectPlanForPolling('9', '', true)
	await i.selectPlanForPolling('8', '', false)
	resolve({ data: plan('9', '1') })
	await first
	assert.equal(i.lastPlanId, '8')
	assert.equal(i.isRosterOnlyPlan(), false)
	assert.deepEqual(i.timeline, ['stop', 'roster request', 'normal'])
})
test('previous cached plan selection uses the original action ID and exits roster-only', async () => {
	const i = instance()
	await i.selectPlanForPolling('9', '1', true)
	i.doRest = async () => ({ data: plan('11', '1') })
	await i.actionDefs.setPlanIdForPolling.callback({
		options: { planid: '11' },
	})
	assert.equal(i.lastPlanId, '11')
	assert.equal(i.isRosterOnlyPlan(), false)
})
test('roster-only one-shot polling never calls Services Live', () => {
	const i = instance()
	i.config.polling = false
	i.rosterOnlyPlan = { serviceTypeId: '1', planId: '11' }
	i.getCurrentLive = () => {
		throw Error('unexpected live request')
	}
	api.startInterval.call(i)
	assert.deepEqual(i.timeline, ['roster request'])
})
const assignment = (id, personId, name, position, status = 'C') => ({
	id,
	attributes: { name, team_position_name: position, status },
	relationships: {
		person: { data: { id: personId } },
		team: { data: { id: '1' } },
	},
})
const teams = [{ type: 'Team', id: '1', attributes: { name: 'Worship' } }]
test('same people and same statuses swapped roles update actual scheduled variables', () => {
	const i = instance()
	i.processTeamPositions({
		data: [assignment('1', '1', 'Alex', 'Mic 1'), assignment('2', '2', 'Sam', 'Mic 2')],
		included: teams,
	})
	assert.equal(i.values.scheduled_worship_mic1, 'Alex')
	assert.equal(i.values.scheduled_worship_mic2, 'Sam')
	i.processTeamPositions({
		data: [assignment('1', '1', 'Alex', 'Mic 2'), assignment('2', '2', 'Sam', 'Mic 1')],
		included: teams,
	})
	assert.equal(i.values.scheduled_worship_mic1, 'Sam')
	assert.equal(i.values.scheduled_worship_mic2, 'Alex')
})
test('individual statuses for a person with multiple roles are updated', () => {
	const i = instance()
	i.processTeamPositions({
		data: [assignment('1', '1', 'Alex', 'Mic 1'), assignment('2', '1', 'Alex', 'Mic 2')],
		included: teams,
	})
	i.processTeamPositions({
		data: [assignment('1', '1', 'Alex', 'Mic 1', 'D'), assignment('2', '1', 'Alex', 'Mic 2')],
		included: teams,
	})
	assert.equal(i.values.scheduled_worship_mic1_status, 'Declined')
	assert.equal(i.values.scheduled_worship_mic2_status, 'Confirmed')
})
test('late roster response from old plan cannot overwrite new roster', async () => {
	const i = instance()
	let resolve
	i.doRest = () => new Promise((r) => (resolve = r))
	i.processTeamPositions = () => {
		assert.fail('stale roster applied')
	}
	api.getTeamPositions.call(i)
	i.lastPlanId = '9'
	resolve({ data: [], included: [] })
	await new Promise((r) => setImmediate(r))
})
test('out-of-order roster responses for the current plan do not undo newer values', async () => {
	const i = instance()
	const requests = []
	i.doRest = () => new Promise((r) => requests.push(r))
	const seen = []
	i.processTeamPositions = (r) => seen.push(r.data[0])
	api.getTeamPositions.call(i)
	api.getTeamPositions.call(i)
	requests[1]({ data: ['new'] })
	await new Promise((r) => setImmediate(r))
	requests[0]({ data: ['old'] })
	await new Promise((r) => setImmediate(r))
	assert.deepEqual(seen, ['new'])
})

test('uncached service type metadata is populated without modifying PCO', async () => {
	const i = instance()
	i.doRest = async (method, url) => {
		assert.equal(method, 'GET')
		return url.endsWith('/plans/9')
			? { data: plan('9', '2') }
			: { data: { id: '2', attributes: { name: 'Special Events' } } }
	}
	await i.selectPlanForPolling('9', '2', true)
	assert.equal(i.values.last_servicetype_name, 'Special Events')
	assert.equal(i.values.last_plan_id, '9')
})

test('late live response from a changed plan does not overwrite roster-only metadata', async () => {
	const i = instance()
	let resolve
	i.doRest = () => new Promise((r) => (resolve = r))
	i.processLiveData = () => assert.fail('stale live data applied')
	api.getCurrentLive.call(i)
	i.lastPlanId = '9'
	i.rosterOnlyPlan = { serviceTypeId: '1', planId: '9' }
	resolve({ data: {} })
	await new Promise((r) => setImmediate(r))
})
