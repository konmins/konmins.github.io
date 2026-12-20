---
title: "StateFlow 和 SharedFlow：一个记状态，一个发通知"
description: "同样是「值变了」，StateFlow 和 SharedFlow 的行为完全不同：一个丢中间值，一个不丢但可能丢在没人听的时候。讲清两者的差别，以及事件为什么会莫名其妙消失。"
pubDate: 2026-12-20T16:00:00
category: Kotlin
tags: ['Kotlin', '协程', 'StateFlow', 'SharedFlow', '热流']
series: Kotlin 协程大白话
---

设想一个搜索框。

用户在输入框里敲了 "kotlin" 这 6 个字母。中间每敲一个键，搜索接口就发一次。

现在问题来了：**这 6 次请求的结果，UI 该怎么处理？**

直觉上，5 个旧结果都没用了，只该显示最后一个。但如果你的代码是这么写的：

```kotlin
queryFlow
    .flatMapLatest { search(it) }
    .collect { show(it) }
```

那没问题——`flatMapLatest` 已经帮你把旧的取消了。

但如果你手里的是一个 `StateFlow`，情况就完全不同了。

## 先把两者的定位说清楚

| | `StateFlow` | `SharedFlow` |
| --- | --- | --- |
| 装的是什么 | **当前状态** | **一串事件** |
| 有初始值吗 | 有，而且必须有 | 没有 |
| 相同的值 | 不会重复通知 | 每次都通知 |
| 订阅者之间的关系 | 订阅制，慢的会漏掉中间值 | 广播制，慢的不漏 |
| 后来的人 | 直接拿到当前值 | 拿不拿到过去看 `replay` |

一句话概括：**StateFlow 回答"现在是什么样"，SharedFlow 回答"刚刚发生了什么"。**

状态是"当前唯一的事实"，所以中间那些旧状态没有意义，丢掉是合理的。事件是"某件事发生了"，每件事都得有人知道，所以不能丢。

## StateFlow 会丢中间值

这是最容易和预期相反的地方。

```kotlin title="StateFlowConflation.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    val state = MutableStateFlow(0)
    val received = mutableListOf<Int>()

    val job = launch {
        state.collect {
            received += it
            delay(100)              // 慢消费者
        }
    }

    delay(50)
    repeat(5) { i ->
        state.value = i + 1
        println("写入 ${i + 1}")
    }
    delay(600)
    job.cancelAndJoin()

    println("消费者实际收到: $received")
}
```

输出：

```text
写入 1
写入 2
写入 3
写入 4
写入 5
消费者实际收到: [0, 5]
```

写了 5 次，消费者只收到 2 个值：最初的 `0` 和最后的 `5`。

中间的 1、2、3、4 全被合并掉了。

这叫 **conflation**（合并）。StateFlow 内置了这个行为，而且是默认的、无法关闭的——因为对"当前状态"来说，中间值本来就是过时的信息。

**这个行为在多数时候是优点。** UI 不用为每一个中间状态重绘一遍。

但它有个前提：**你的消费者必须只关心"最新值"。** 如果你的业务需要每一条都处理（比如埋点、持久化每一笔），StateFlow 就是错的工具。

### 相同的值不会重复通知

```kotlin title="StateFlowDistinct.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import java.util.concurrent.atomic.AtomicInteger

fun main() = runBlocking {
    val state = MutableStateFlow(0)
    val count = AtomicInteger()

    val job = launch { state.collect { count.incrementAndGet() } }
    delay(50)

    state.value = 0        // 和当前值一样
    state.value = 0
    delay(50)
    println("写了 3 次 0，通知了 ${count.get()} 次")

    state.value = 1
    delay(50)
    println("再写 1 次 1，通知了 ${count.get()} 次")

    job.cancelAndJoin()
}
```

输出：

```text
写了 3 次 0，通知了 1 次
再写 1 次 1，通知了 2 次
```

写三次 0，只通知了一次（初始值那次）。改成 1，又通知一次。

这是 `StateFlow` 内置的 `distinctUntilChanged` 语义。实际用起来很省心——你不用自己判断"值有没有真的变"。

反过来想，这也有个陷阱：**如果你需要知道"被写了多少次"，StateFlow 帮不了你。** 它只保证"值不同才通知"。

## SharedFlow 不丢值

换成 SharedFlow，同样的慢消费者，收到的东西完全不同。

```kotlin title="StateFlowVsSharedFlow.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    val state = MutableStateFlow(0)
    val shared = MutableSharedFlow<Int>(replay = 0)

    val stateGot = mutableListOf<Int>()
    val sharedGot = mutableListOf<Int>()

    val j1 = launch { state.collect { stateGot += it; delay(100) } }
    val j2 = launch { shared.collect { sharedGot += it; delay(100) } }
    delay(50)

    repeat(4) { i ->
        state.value = i + 1
        shared.emit(i + 1)
    }
    delay(600)
    j1.cancel(); j2.cancel()

    println("StateFlow 收到: $stateGot")
    println("SharedFlow 收到: $sharedGot")
}
```

输出：

```text
StateFlow 收到: [0, 2, 3, 4]
SharedFlow 收到: [1, 2, 3, 4]
```

差别一目了然：

- **StateFlow 丢掉了 1**（中间的 2 被合并了）
- **SharedFlow 一个没丢**，1、2、3、4 全在

代价是 SharedFlow 的 `emit` 会等所有订阅者处理完——它不合并，只能一个个排队送。

而且 SharedFlow 是**广播**：一个值发给所有订阅者，不是分发给"下一个"。

```kotlin title="Broadcast.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    val shared = MutableSharedFlow<Int>(replay = 0)
    val a = mutableListOf<Int>()
    val b = mutableListOf<Int>()

    val j1 = launch { shared.collect { a += it } }
    val j2 = launch { shared.collect { b += it } }
    delay(50)

    shared.emit(42)
    delay(100)

    println("订阅者甲: $a   订阅者乙: $b")
    j1.cancel(); j2.cancel()
}
```

输出：

```text
订阅者甲: [42]   订阅者乙: [42]
```

两个都收到了。

## replay：让后来的人看到过去

`replay` 是 SharedFlow 的一个参数，意思是"新订阅者进来时，先把最近 N 个值补给它"。

```kotlin title="Replay.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    val shared = MutableSharedFlow<Int>(replay = 2)

    val first = mutableListOf<Int>()
    val job1 = launch { shared.collect { first += it } }
    delay(50)

    shared.emit(1)
    shared.emit(2)
    shared.emit(3)
    delay(100)
    println("第一个订阅者收到: $first")

    val second = mutableListOf<Int>()
    val job2 = launch { shared.collect { second += it } }
    delay(100)
    println("第二个订阅者（后来的）收到: $second")

    job1.cancel(); job2.cancel()
}
```

输出：

```text
第一个订阅者收到: [1, 2, 3]
第二个订阅者（后来的）收到: [2, 3]
```

第二个订阅者一进来就拿到了 `[2, 3]`——`replay = 2` 保留了最近两个值。

`replay` 的大小怎么定，看你要不要让"晚来的人"补上错过的东西：

- `replay = 0` —— 谁都不补
- `replay = 1` —— 补最后一个（够用来说"当前状态"）
- `replay = N` —— 补最近 N 条

## 事件丢失的经典坑

`replay = 0` 意味着**没人订阅的时候，事件直接消失**。

```kotlin title="EventLost.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    val shared = MutableSharedFlow<Int>(replay = 0)

    shared.emit(1)          // 此刻没有任何订阅者
    shared.emit(2)
    delay(50)

    val got = mutableListOf<Int>()
    val job = launch { shared.collect { got += it } }
    delay(100)

    println("后来的订阅者收到: $got")
    job.cancel()
}
```

输出：

```text
后来的订阅者收到: []
```

两个事件就这么没了。

这个坑在真实项目里长这样：用户点了"提交成功"的提示，结果因为收集 ViewModel 状态的协程刚好还没启动，**提示没弹出来**。日志里什么都没有，因为事件确实发出去了，只是没人听。

修法通常有两条：

**要么把 `replay` 调大**，让后来的人能补上。代价是内存里要留着这些事件。

**要么干脆用 StateFlow。** 如果这个"事件"其实是个状态（比如"当前是成功状态还是失败状态"），那它本来就该是 StateFlow——它不会丢，因为任何人来都能拿到当前值。

**要么在发送前确保有人在听。** 比如用 `MutableSharedFlow(replay = 1)` 或者干脆换成 `Channel`。

## Android 上的一个提醒

在 Android 里收集这两个流，别直接 `launch { flow.collect { } }`，否则页面切后台了还在收，UI 已经没了还持有引用。

```kotlin
lifecycleScope.launch {
    repeatOnLifecycle(Lifecycle.State.STARTED) {
        viewModel.uiState.collect { render(it) }
    }
}
```

`repeatOnLifecycle` 会在页面进入 STARTED 时开始收集，离开时取消收集——这正好利用了 Flow 可取消的特性。

这一篇的细节留给后面的 Android 落地篇再展开，这里先记住用法就行。

## 最后

选哪个，一句话：

**要"当前是什么"就用 StateFlow，要"刚刚发生了什么"就用 SharedFlow。**

三个容易记混的点：

**StateFlow 丢中间值。** 这是特性不是 bug。慢消费者只会拿到最新的那个。

**SharedFlow 在没人听的时候丢事件。** `replay = 0` 时最容易踩。

**StateFlow 相同值不通知。** 想统计"写了多少次"的话，别用它。

---

下一篇讲 callbackFlow——把只会用回调的老 SDK 拖进协程世界。它的难点不在写法，在**成对的注册和注销**。
