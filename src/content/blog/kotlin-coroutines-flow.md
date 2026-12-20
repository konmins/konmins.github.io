---
title: "Flow：它不是异步的 List"
description: "很多人以为 Flow 就是个异步的 List，其实它解决的是「值会一个一个来」这件事。讲清冷流、collect 为何是挂起函数、慢消费者如何反压上游，以及上下文保持这条铁律。"
pubDate: 2026-12-20T14:00:00
category: Kotlin
tags: ['Kotlin', '协程', 'Flow', '背压', 'flowOn']
series: Kotlin 协程大白话
---

先看同一个需求的两种写法。

```kotlin title="CallbackVsFlow.kt"
import kotlinx.coroutines.*

// 回调写法
fun loadWithCallback(onData: (List<String>) -> Unit) {
    onData(listOf("a", "b", "c"))
}

// Flow 写法
fun loadAsFlow(): Flow<String> = flow {
    listOf("a", "b", "c").forEach { emit(it) }
}
```

看起来 Flow 只是把回调换了个写法，但差别比这大。

Flow 真正解决的是一件事：**值是一个一个到的，而且这个"到"的过程是可以被取消的。**

`emit` 是挂起函数，`collect` 也是挂起函数——这一条撑起了 Flow 的全部价值。

## Flow 是冷的：不 collect 就什么都不会发生

```kotlin title="ColdFlow.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    println("还没 collect")

    val f = flow {
        println("flow 块开始执行")
        emit(1)
        emit(2)
        println("flow 块执行完")
    }

    println("现在才 collect")
    f.collect { println("收到 $it") }
}
```

输出：

```text
还没 collect
现在才 collect
flow 块开始执行
收到 1
收到 2
flow 块执行完
```

`flow { }` 里的代码在**定义的时候一行都没跑**。它只是把一段代码包起来，等有人来 `collect` 才执行。

这跟 `List` 正好相反：List 在你手里就已经是数据了，Flow 在你手里只是一段"将来可能会产生数据"的描述。

所以 Flow 有一个 List 没有的性质——**同一个 Flow 可以被 collect 很多次，每次都是从头跑一遍**。

```kotlin title="CollectTwice.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    val f = flow {
        println("   这一行每次 collect 都会打印")
        emit(1)
    }
    println("第一次 collect")
    f.collect { }
    println("第二次 collect")
    f.collect { }
}
```

输出：

```text
第一次 collect
   这一行每次 collect 都会打印
第二次 collect
   这一行每次 collect 都会打印
```

## collect 是顺序的，而且会等

这是 Flow 最要紧的性质，也是它和回调最大的区别。

```kotlin title="SequentialCollect.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    val f = flow {
        repeat(3) { i ->
            println("上游发射 $i")
            emit(it)
        }
    }

    f.collect {
        println("消费者收到 $it，开始睡")
        delay(200)
        println("消费者睡醒")
    }
}
```

输出：

```text
上游发射 0
消费者收到 0，开始睡
消费者睡醒
上游发射 1
消费者收到 1，开始睡
消费者睡醒
上游发射 2
消费者收到 2，开始睡
消费者睡醒
```

严格交替，一来一回。

这背后是一个反直觉但很重要的机制：**上游的 `emit` 会等下游处理完。** 消费者不吭声，上游就卡在那一行发不出下一个。

用行话讲，这叫**背压**（backpressure）：下游处理不过来，上游自动减速。不需要你自己去搞什么缓冲队列。

对比回调写法就明白差别在哪了：

```kotlin
// 回调：上游一股脑全推给你，你只能自己想办法处理不过来的情况
fun loadWithCallback(onData: (List<String>) -> Unit) {
    onData(listOf("a", "b", "c"))
}
```

回调是"我不管你接不接得住"。Flow 是"我等你"。

而因为 `emit` 和 `collect` 都是挂起函数，**整条链随时可以被取消**——这是第 05 篇那套取消机制在 Flow 里的直接体现。回调做不到这件事。

## 想要"新的来了就丢掉旧的"，用 collectLatest

`collect` 是排队处理，`collectLatest` 是插队：新的值一来，正在处理的那个立刻作废。

```kotlin title="CollectLatest.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    val f = flow {
        repeat(3) {
            emit(it)
            delay(200)
            println("上游处理完 $it")
        }
    }

    f.collectLatest { v ->
        println("消费者收到 $v，开始处理")
        delay(500)
        println("消费者处理完 $v")
    }
}
```

输出：

```text
消费者收到 0，开始处理
上游处理完 0
消费者收到 1，开始处理
上游处理完 1
消费者收到 2，开始处理
上游处理完 2
消费者处理完 2
```

看清楚了吗——**"消费者处理完 0"和"消费者处理完 1"始终没有出现**，只有最后一个跑完了。

前面两个消费者在新的值到来时被取消了。这正是搜索框输入该用的算子：用户敲了"协"又敲"程"，只处理最后一个"协程"，中间那个直接丢掉。

```kotlin
searchQuery.debounce(300)
    .distinctUntilChanged()
    .flatMapLatest { keyword -> search(keyword) }   // 新关键词来了就取消旧的搜索
    .collect { results -> show(results) }
```

## 铁律：不能在 flow 块里换线程发数据

这条踩过的人很多，报错信息还特别唬人：

```text
IllegalStateException: Flow invariant is violated:
		Flow was collected in [BlockingCoroutine{Active}@...],
		but emission happened in [DispatchedCoroutine{Active}@..., Dispatchers.IO].
		Please refer to 'flow' documentation or use 'flowOn' instead
```

翻译一下就是：**收集的时候在一个线程，发数据的时候在另一个线程**，这不允许。

```kotlin title="WrongCrossThread.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    try {
        flow {
            withContext(Dispatchers.IO) {
                emit(1)          // ← 跨线程 emit，报错
            }
        }.collect { println("收到 $it") }
    } catch (e: Exception) {
        println("报错: ${e::class.simpleName}")
        println(e.message?.lines()?.first())
    }
}
```

输出：

```text
报错: IllegalStateException
Flow invariant is violated:
```

正确的做法是用 `flowOn`，它专门用来换**上游**的线程：

```kotlin title="FlowOn.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    val f = flow {
        println("上游线程: ${Thread.currentThread().name}")
        emit(1)
    }

    f.flowOn(Dispatchers.IO).collect {
        println("下游线程: ${Thread.currentThread().name}")
    }
}
```

输出：

```text
上游线程: DefaultDispatcher-worker-1
下游线程: main
```

上游去了 IO 线程，下游还留在原来的线程。`flowOn` 只影响它上游的部分，下游不受影响——这个设计就是让"数据从哪来"和"数据给谁用"两件事解耦。

想同时换下游的线程，用 `flowOn` + `collectOn` 一起：

```kotlin
data
    .flowOn(Dispatchers.IO)      // 生产数据的地方去 IO
    .collectOn(Dispatchers.Main) // 消费的地方回主线程
    .collect { render(it) }
```

## 几个常用算子

```kotlin title="CommonOperators.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    val src = flow {
        emit(1); emit(2); emit(3); emit(4); emit(5)
    }

    println("toList  = ${src.toList()}")
    println("first   = ${src.first()}")
    println("take(3) = ${src.take(3).toList()}")
    println("filter  = ${src.filter { it % 2 == 1 }.toList()}")
    println("map     = ${src.map { it * 10 }.toList()}")
}
```

输出：

```text
toList  = [1, 2, 3, 4, 5]
first   = 1
take(3) = [1, 2, 3]
filter  = [1, 3, 5]
map     = [10, 20, 30, 40, 50]
```

`take(1)` 有个值得单独说的行为——它会让上游**提前收工**，后面的数据根本不会发出来：

```kotlin title="TakeOne.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

fun main() = runBlocking {
    var count = 0
    flow {
        repeat(5) {
            count++
            println("发射第 $count 个")
            emit(it)
        }
    }.take(1).collect { println("收到 $it") }

    println("一共发射了 $count 个")
}
```

输出：

```text
发射第 1 个
收到 0
一共发射了 1 个
```

不是"发 5 个、收 1 个"，是"只发了 1 个"。这个差别在做分页、只取首条的时候很值钱。

## 什么时候别用 Flow

Flow 不是升级版 List。有些场景它就是多余的：

**数据本来就有、而且一次拿完就行** —— 用 List。`val list = loadFromDb()` 比 `flow { emitAll(loadFromDb()) }.toList()` 干净得多。

**只有一个数据** —— `async` / `await` 更直接。

**事件只触发一次、不需要流式处理** —— 普通函数 + 回调。

Flow 的价值在于：**值会一个一个来，而且来的过程可能很长，中间可能出意外。** 网络分批返回、数据库持续查询、传感器读数——这些场景里，你能 collect 一次就拿到全部、能随时取消、能自动背压，这些能力加起来才值当写 `flow { }` 那一层包装。

## 最后

如果只带走一件事：**`emit` 会等下游。**

这一句推导出 Flow 的所有行为——顺序、背压、取消。写 Flow 的时候只要问自己一句"上游会不会被卡住"，答案永远是"会，而且这是设计好的"。

需要换线程就用 `flowOn`，别在块里 `withContext`。

---

下一篇讲 StateFlow 和 SharedFlow。这两个是"热流"，行为和 Flow 完全不同——最直接的差别是，Flow 慢消费者会丢值还是不会，答案跟你的直觉正好相反。
