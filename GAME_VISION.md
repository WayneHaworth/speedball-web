# Speedball Web · Game vision

*Working title. This is a creative brief for anyone making decisions about the game. The prototype is still finding its fun.*

**Imagine the most lucrative televised sport on the planet. The stadium is immaculate. The tackles are savage.**

We're building a fast, physical arcade sport for the browser. Two teams of four chase a steel ball around an enclosed court. A defender can put you on the floor in a single hit. A well-timed pass can leave that same defender sliding through empty space. We want both outcomes to feel fantastic.

The match should be easy to follow from the sofa and hard to walk away from after a narrow loss. The best sign we're getting close is when someone asks for a rematch because they know exactly what they'll try next.

## The play we want to make possible

You're a Striker breaking down the wing. A Brawler comes across to close the gap. You've got enough stamina for one more burst, but your teammate has just slipped behind the defence.

You hold the ball a fraction longer. The Brawler commits. You pass just before the hit, take the knockdown and watch your teammate volley it past the keeper.

From the stands, everyone can see who scored. The player on the floor knows who made the goal.

That exchange is a design target. The timing, the space to make the pass and the defender's chance to read it are all things we still need to prove in play.

## How the sport should feel

| Principle | What it means on the court |
| --- | --- |
| Trust the controls | With the ball, the button chooses the action and the hold sets the power. A quick shot past a teammate must never snap into a pass. |
| Make contact a commitment | A clean tackle can turn defence into attack. A missed dive leaves a gap. Give the attacker enough warning to bait the hit and the defender a reason to hold their ground. |
| Give speed a cost | A burst can win a loose ball. Spend everything getting there and you may be too winded to escape with it. The player should see that risk before committing. |
| Make teammates matter | A Brawler can draw pressure and open a lane. A Striker can exploit it. Both should have a reason to pass, and both should be dangerous with the ball. |
| Reward invention | A bank shot, a sliding scoop or a late bend on a throw should feel repeatable with practice. Players should be able to explain how they pulled it off. |

In the prototype, each side fields a forward, two wings and a keeper. Matches last two minutes. Goals are the main prize. Four shared stamina pads give players a reason to break wide and leave a direct route to goal. Match length, scoring values, team composition and assists are open to change as we play.

## Art direction

### A prime-time sport from the future

The league has money. Clubs have identities, athletes have fans, and every piece of equipment looks like someone won a contract to manufacture it. The broadcast crew has picked the best angle to show just how hard that tackle landed.

Keep the bright, graphic quality of the current court. The tension comes from seeing heavily armoured athletes do outrageous things in a venue polished for television. A pristine white goal frame with a few deep impact marks tells that story better than a whole arena covered in grime.

### What the eye should find first

1. **The ball and the contest around it.** Keep the steel ball distinct against dark armour, bright reflections and the boards. Make the selected player and possession obvious at match speed.
2. **The next play.** A teammate in space, a closing defender and the opening to goal should all be readable before the ball arrives.
3. **The occasion.** The crowd, lighting and league graphics give the match scale. They can take centre stage in the pause after a goal.

Judge visual changes from the broadcast camera with all eight players on court. Watch a fast turnover near the boards. Can you see the loose ball, the nearest defender and the outlet pass in the same shot? If the camera moves too late or the glass obscures the play, fix that first.

The game runs in Three.js with WebGPU and a WebGL2 fallback. Protect input response and smooth motion on both. If a packed grandstand makes a last-second pass harder to time, simplify the crowd.

### Colour, light and materials

| Element | Direction |
| --- | --- |
| Court | Midnight blue with a fine satin grain. Keep the paint matte and the reflections soft enough that a ball crossing a pool of light stays visible. |
| Architecture | White panelwork, dark structural metal and ice-blue energy glass. Use rounded corners and substantial fittings that look capable of taking a hit. |
| Teams | Strong red and blue identities carried by the armour and the goal ends. Preserve the gold marker for a second local teammate. Players should still recognise a Brawler or Striker in silhouette. |
| Stadium lighting | Cool floodlights and pale blue-white stair lights. Keep a little warm white in the upper gallery to separate the stands from the court. Reserve bloom for physical lights, LEDs and the energy glass. |
| Player information | Keep rings, aiming lines and counters sharp. The coloured selection band doubles as stamina. Its inner rim stays visible even when the player is exhausted. |
| Wear | Put boot scuffs in turning lanes, rubber streaks near the crease and impacts on the boards. Leave quieter areas of the floor alone. |

### Athletes and equipment

Push the contrast between the broad, top-heavy Brawler and the lean, quick Striker. Give them different ways of waiting for the ball. A Brawler plants their feet and braces for contact. A Striker shifts their weight, ready to cut. Watch the boots during turns, stops and recoveries. Sliding feet can make even the heaviest character feel weightless.

Centre the four stamina pads in the outside lanes, aligned with the inner wall markers. Graphite coils sit under glass inside a bevelled rim. A full mint ring means the pad is ready. On contact, light moves through the coils, the player's stamina band fills and the pad goes dark. The six segments relight in sequence. Players and the ball can cross freely.

### Broadcast and sound

Give the league its own typography, club marks and fictional sponsors. Let a ribbon board carry a team identity across the stadium. Save its fastest movement for stoppages.

A player should be able to hear the difference between a clean catch, a steel ball hitting the boards and a shoulder meeting armour. Let the crowd rise as a chance opens up. A near miss deserves a different reaction from a routine save.

## Creative references

| Reference | What to study |
| --- | --- |
| *Speedball 2* | The speed of a turnover and the pleasure of a perfectly timed hit. |
| *Rocket League* | How a stadium can put on a show while the ball remains easy to track. |
| *Overwatch* | How proportions, posture and material choices communicate a role at a distance. |
| *WipEout* | How typography, team liveries and sponsor graphics make a fictional competition feel established. |

Develop original clubs, athletes, equipment and league graphics. A good test of our identity is whether someone could recognise the sport from a cropped shot of the boards, a player's shoulder and a strip of court.

## What to prove next

**The first priority is a possession worth replaying.** Start with a short two-on-one drill on the existing court. Put the same players back in the same positions after each attempt. Swap sides and try it again.

- Can the ball carrier tempt the defender into a tackle, then beat them with either a pass or a burst?
- Can the defender spot the trick on the next attempt and punish it?
- Can a spectator tell why possession changed hands, even with the HUD hidden?

If one choice wins every time, change one thing and replay the situation. Start with the space between players, the time a missed tackle costs or how quickly a pass reaches its target. Keep the change that produces a more interesting second attempt.

Watch for sliding boots, disappearing player rings and unreadable charge states as players cross the pads. A reactive crowd and original league branding are the biggest opportunities to turn the empty venue into a match-day broadcast.

Revisit this brief when playtesting changes our minds. Record the play that convinced us.
