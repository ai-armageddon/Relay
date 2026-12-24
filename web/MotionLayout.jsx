import React, { Component, createRef } from 'react'

const motion = window.matchMedia('(prefers-reduced-motion: no-preference)')
const easing = 'cubic-bezier(.22, 1, .36, 1)'

// React calls getSnapshotBeforeUpdate before it mutates the DOM. Comparing
// the same elements immediately after the commit keeps focus and scroll intact,
// even when a poll inserts a card above the one the user is reading.
export class MotionLayout extends Component {
  root = createRef()
  animations = new Map()

  cancel = () => {
    for (const [animation, cleanup] of this.animations) {
      animation.cancel()
      cleanup()
    }
  }

  componentDidMount() {
    motion.addEventListener('change', this.cancel)
  }

  componentWillUnmount() {
    motion.removeEventListener('change', this.cancel)
    this.cancel()
  }

  animate(node, frames, options, done) {
    const animation = node.animate(frames, options)
    const cleanup = () => {
      animation.onfinish = animation.oncancel = null
      this.animations.delete(animation)
      done?.()
    }
    this.animations.set(animation, cleanup)
    animation.onfinish = animation.oncancel = cleanup
  }

  getSnapshotBeforeUpdate(previous) {
    if (!motion.matches || document.hidden || previous.watch === this.props.watch) return null
    const rows = this.root.current.querySelectorAll(this.props.items)
    return Array.from(rows, node => [node, node.getBoundingClientRect()])
  }

  componentDidUpdate(previous, state, before) {
    if (!before) return
    // Batch layout reads. Only animate rows in or near the viewport.
    const moves = [], exits = []
    for (const [node, old] of before) {
      if (!node.isConnected) {
        if (old.bottom > 0 && old.top < innerHeight && node.matches('.card')) exits.push([node, old])
        continue
      }
      const rect = node.getBoundingClientRect()
      const delta = old.top - rect.top
      if (Math.abs(delta) < 1 || node.matches('.dragging') ||
          (old.top > innerHeight && rect.top > innerHeight) || (old.bottom < 0 && rect.bottom < 0)) continue
      moves.push([node, delta])
    }
    for (const [node, delta] of moves) {
      // Large batches should not send cards flying across the whole screen.
      const far = Math.abs(delta) > Math.max(360, innerHeight * .65)
      const from = far ? {opacity:0, transform:`translateY(${Math.sign(delta)*16}px)`}
        : {transform:`translateY(${delta}px)`}
      // Let outgoing text fade before its neighbor slides over the same area.
      this.animate(node, [from, {transform:'translateY(0)'}], {
        duration:320, easing, composite:far ? 'replace' : 'add',
        delay:delta > 0 && exits.length ? 95 : 0, fill:'backwards',
      })
    }
    for (const [node, rect] of exits) {
      // The actual card is gone. Briefly fade its inert visual copy without
      // delaying a server update or keeping any of its controls interactive.
      const copy = node.cloneNode(true)
      copy.inert = true
      copy.setAttribute('aria-hidden','true')
      copy.querySelector('.menu-list')?.remove()
      Object.assign(copy.style, {
        position:'fixed', pointerEvents:'none', animation:'none', margin:0,
        top:rect.top+'px', left:rect.left+'px', width:rect.width+'px', height:rect.height+'px',
      })
      document.body.append(copy)
      this.animate(copy, [{opacity:1}, {opacity:0, transform:'translateY(-5px) scale(.985)'}],
        {duration:120, easing:'ease-out', fill:'forwards'}, () => copy.remove())
    }
  }

  render() {
    const {watch,items,...props} = this.props
    return <div ref={this.root} {...props}/>
  }
}
