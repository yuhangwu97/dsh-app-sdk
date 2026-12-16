const tools = document.querySelector('.pilots-tools')
const search = tools.querySelector('input')
const buttons = [...tools.querySelectorAll('[data-kind]')]
const cards = [...document.querySelectorAll('.pilots-cards article')].map((card) => ({
  card,
  text: [card.dataset.key, card.id, card.textContent].join(' ').toLowerCase(),
}))

function filter() {
  const kind = buttons.find((button) => button.getAttribute('aria-pressed') === 'true').dataset.kind
  const query = search.value.trim().toLowerCase()
  let visible = 0
  for (const { card, text } of cards) {
    card.hidden = (kind !== 'all' && kind !== card.dataset.type) || !text.includes(query)
    if (!card.hidden) visible++
  }
  document.querySelector('#pilots-empty').hidden = visible !== 0
}
for (const button of buttons) {
  button.addEventListener('click', () => {
    for (const item of buttons) item.setAttribute('aria-pressed', String(item === button))
    filter()
  })
}
search.addEventListener('input', filter)
tools.hidden = false
filter()
